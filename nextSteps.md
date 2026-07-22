# nextSteps.md — staxis-backend

Living handoff doc: where the repo stands today, and what to do next.

**Last updated:** 2026-07-17 · **Branch:** `master` · **Last commit:** `51bd3f5 Updated the code and added the ondemand`

---

## Present snapshot

### What this is

A NestJS 11 + Prisma 7 + Postgres API serving two revenue models against one database:

- **Subscriptions** — companies subscribe to DB-driven plans (`Track` → `Plan` → `Bundle`), gated globally by `SubscriptionGuard`.
- **On-Demand services** — quote-to-cash engagements (`ServiceRequest`) and direct storefront purchases (`ServiceOrder`), both payable by guests through tokenised public links.

Supporting domains: support ticketing, a lead-scoring audit tool, blog, SEO metadata, invoices/PDFs, broadcasts, and in-app + Expo push notifications. Payments run through Paystack; uploads through Cloudflare R2; mail through Mailjet.

Deployment is Docker Compose + nginx + Certbot on a production server, driven by the `Makefile`. Containers still carry legacy `careplus` naming.

### Recent trajectory (from git history)

The last several commits track a clear arc: mobile app support → subscription-expiry behaviour → admin surface → cron/status transitions → **the On-Demand module** (`51bd3f5`), which is the newest and least-settled area of the codebase.

### What this session changed

No application code was touched. This session was a documentation and audit pass that added three files:

| File | Purpose |
|---|---|
| `CLAUDE.md` | Full architecture, commands, and gotchas for Claude Code. Source of truth. |
| `AGENTS.md` | Thin pointer to CLAUDE.md for Codex/other agents, plus the five highest-friction rules. |
| `nextSteps.md` | This file. |

A verification probe (`tsconfig.probe.json`) was created to diagnose the test failure below, then removed. The working tree is otherwise untouched.

### Verified findings from the audit

These were each confirmed by running or inspecting the code — they are facts, not guesses.

1. **The test suite is entirely broken.** `pnpm test` → **5 of 5 suites fail to compile, 0 tests run.** Root cause is confirmed: `tsconfig.json` sets `"types": ["node","pdfkit"]`, which overrides TypeScript's default auto-loading of every `@types/*` package. `@types/jest` is installed but never loaded, so `describe`/`it`/`expect` are undefined. Adding `"jest"` to that array makes the whole project compile clean (verified via an isolated probe tsconfig with `tsc --noEmit`).
2. **All five existing specs are Nest CLI stubs** (`expect(service).toBeDefined()`, 18–22 lines each). Real test coverage is effectively **zero**, including on the money paths.
3. **Schema is applied with `prisma db push --accept-data-loss` on every container start** (`entrypoint.sh`), and there is no `prisma/migrations` directory. `make migrate` (`prisma migrate deploy`) therefore has nothing to apply — it is a silent no-op.
4. **`src/auth/token.service.ts` is dead code.** It is registered and exported in `AuthModule` but injected nowhere. It signs access tokens with `JWT_ACCESS_SECRET`, while `JwtStrategy` only ever validates against `JWT_SECRET`. Both env vars hold the same 32-char value today, which masks the divergence.
5. **Paystack verification logic is duplicated** across `payment.service.ts` (subscriptions) and `ondemand.service.ts` (orders/requests) — two independent implementations of the same verify-then-check-idempotency sequence.
6. **The API container has no healthcheck.** `docker-compose.yml` defines one for Postgres (`pg_isready`) only, and the app's sole root route is `GET /` returning a hello string.
7. **`README.md` is unmodified NestJS boilerplate** and describes nothing about this project.

---

## Future snapshot

Ordered by leverage. Items 1–3 are the ones that carry real risk today.

### 1. Unbreak the test suite — then cover the money paths

**Fix (one line, verified):** add `"jest"` to `types` in `tsconfig.json`:

```jsonc
"types": ["node", "pdfkit", "jest"],
```

That alone turns 5 failing suites into 5 passing ones. It is necessary but not sufficient — the suites only pass because they assert nothing.

Then write tests that actually earn their keep, in this order:

- **`src/guards/subscription.util.ts` first.** `evaluateSubscription` is a pure function with no I/O, it is the single source of truth for every entitlement decision, and it has branches that are easy to get wrong (`ACTIVE` but `paymentVerified: false`; `TRIAL` past `trialEndsAt`; `PAST_DUE` inside vs. outside the grace window; null company). Highest value per line of test in the repo.
- **Paystack idempotency** in `payment.service.ts` and `ondemand.service.ts` — that a replayed `reference` returns `alreadyProcessed` instead of double-crediting.
- **`SubscriptionGuard`'s BILLING-ticket escape hatch** — that it can't be used to bypass the gate on other writes, and that the reply path reads the ticket's stored category rather than the request body.

### 2. Introduce real migrations

`db push --accept-data-loss` on every container start is the single largest operational risk here: one column rename in `schema.prisma` silently drops production data on the next deploy. Baseline the current schema (`prisma migrate diff` against an empty database, or `migrate dev --create-only` to generate an initial migration), switch `entrypoint.sh` to `prisma migrate deploy`, and `make migrate` becomes real instead of a no-op.

Do this before the next schema change, and take a `make backup-db` first.

### 3. Resolve the TokenService / JWT-secret divergence

Two token implementations, two secrets, one validator. The safe move is to **delete `TokenService`** and drop `JWT_ACCESS_SECRET` from the env, since `AuthService` is the live path and `TokenService` is injected nowhere. If instead it is meant to replace `AuthService`'s token logic (it does add refresh-token rotation with bcrypt-hashed storage), reconcile it onto `JWT_SECRET` and migrate `AuthService` over deliberately — but don't leave both in place, where a secret rotation would break auth in a way that's very hard to trace.

### 4. Extract shared Paystack verification

Fold the duplicated verify-then-check-idempotency sequence from `payment.service.ts` and `ondemand.service.ts` into one shared service. Two copies of a payment path is two places for a security fix to be applied to only one.

### 5. Operational hardening

- Add a real `GET /health` (DB ping via `PrismaService`) and an API healthcheck in `docker-compose.yml`, so Compose and nginx can tell a live API from a hung one. `PrismaService` already does a `SELECT 1` warmup on boot — reuse that shape.
- Replace the boilerplate `README.md` with something project-specific, or delete it and point at `CLAUDE.md`.
- Decide on the legacy `careplus` naming in `docker-compose.yml`/`Makefile`. Renaming touches live container names and DB credential defaults, so it's a deliberate migration, not a find-and-replace.

### 6. Settle the On-Demand module

It is the newest surface (`51bd3f5`) and carries the most unresolved edges — guest→account provisioning on approval, the `ServiceRequest` vs. `ServiceOrder` split, and `publicToken` magic-link exposure. Worth a focused review before it accumulates dependents, particularly on how long a `publicToken` stays valid and what it authorizes.

---

## Open questions for the team

These need a human decision; an agent shouldn't guess:

- Is `TokenService` an abandoned experiment (delete) or an in-progress migration (finish)?
- Is `Company.plan` (`PlanType` enum) fully superseded by `Company.selectedPlans`, or does anything still read it?
- Should `publicToken` links expire, and does one grant access to a single request/order only?
- Is the `careplus` naming worth migrating, or is it permanent legacy?
