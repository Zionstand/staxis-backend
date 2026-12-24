# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Staxis backend — a NestJS 11 API for a Nigerian IT-services company. It serves two revenue models against one Postgres database:

1. **Subscriptions** — companies subscribe to plans (grouped into tracks/bundles), gated by `SubscriptionGuard`.
2. **On-Demand services** — quote-to-cash engagements (`ServiceRequest`) and direct storefront purchases (`ServiceOrder`), both payable by guests via tokenised public links.

Supporting domains: support ticketing, a lead-generating audit tool, blog, SEO metadata, invoices/PDFs, broadcasts, and in-app + Expo push notifications.

Package manager is **pnpm**. The API listens on `PORT` (default `10000`), bound to `0.0.0.0`.

## Commands

```bash
pnpm install --frozen-lockfile # reproducible install; runs `prisma generate` via postinstall
pnpm run start:dev        # watch mode
pnpm run start:prod       # node dist/src/main
pnpm run build            # nest build
pnpm run lint             # eslint --fix
pnpm run format           # prettier
pnpm run seed             # seeds tracks/plans/audit data (prisma/seed.ts)
```

Tests (Jest, `rootDir: src`, matches `*.spec.ts`):

```bash
pnpm test                                   # all unit tests
pnpm test -- auth.service                   # single file by pattern
pnpm test -- -t "should reject expired"     # single test by name
pnpm run test:cov
pnpm run test:e2e                           # test/jest-e2e.json
```

Postgres tests (`test/db/*.db-spec.ts`, also run in CI) apply the real migrations to a throwaway database and refuse non-local hosts. Use them for anything that depends on the database itself: migrations, row locks, constraints, money columns.

```bash
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres pnpm run test:db
```

Database — **versioned Prisma migrations (`prisma/migrations/`) with safe `USE_PRISMA_MIGRATE` rollout**:

```bash
pnpm exec prisma generate                   # regenerate client after schema edits
pnpm exec prisma migrate deploy             # apply versioned migrations (used when USE_PRISMA_MIGRATE=true)
pnpm exec prisma db push                    # legacy fallback when USE_PRISMA_MIGRATE is unset
pnpm exec prisma studio
```

Deployment uses Docker/Render (and `Makefile` for VPS workflows). CI runs automatically via `.github/workflows/ci.yml` (`prisma generate`, `eslint`, `nest build`, `jest --runInBand`, `test:dependencies`, `check-entrypoint.test.cjs`).

## Architecture

### Prisma client lives in `generated/`, not `@prisma/client`

`schema.prisma` sets `output = "../generated/prisma"` using the newer `prisma-client` generator. Import from the generated path, never from `@prisma/client`:

```ts
import { PrismaClient } from 'generated/prisma/client';
import { TicketStatus, Role } from 'generated/prisma/enums';
```

`generated/prisma` is **gitignored**, so a fresh clone has no client until `prisma generate` runs (`postinstall` handles this). TypeScript path aliases (`tsconfig.json`): `src/*`, `emails/*`, `generated/*`.

`PrismaService` extends `PrismaClient` with `@prisma/adapter-pg` over a `pg` Pool, issues a `SELECT 1` on boot, and implements `OnModuleDestroy` (`$disconnect()` + `pool.end()`).

### Migrations rollout (`entrypoint.sh`)

`prisma/migrations/` contains the `0_init` baseline plus incremental migrations (starting with core query indexes). To prevent `P3005` on existing live databases before baselining, `entrypoint.sh` gates `prisma migrate deploy` behind `USE_PRISMA_MIGRATE=true` and falls back to `prisma db push` (never `--accept-data-loss`) when unset. Once production Neon is baselined via `pnpm exec prisma migrate resolve --applied 0_init`, flip `USE_PRISMA_MIGRATE=true` in Render.

### Global Guard Pipeline (`JwtAuthGuard` → `SubscriptionGuard` → `ThrottlerGuard`)

`app.module.ts` registers three global `APP_GUARD`s in strict order:
1. **`JwtAuthGuard`** — validates cookies/Bearer JWT and populates `req.user` (honors `@Public()`). **Every unauthenticated endpoint must be decorated with `@Public()`.**
2. **`SubscriptionGuard`** — reads `req.user` and evaluates `src/guards/subscription.util.ts` (`evaluateSubscription`). **Change entitlement rules in `subscription.util.ts`, not the guard**, so `/user/subscription` stays in sync.
3. **`ThrottlerGuard`** — global rate limiting via `@nestjs/throttler`, layered alongside DB-backed `AuthRateLimitGuard` and `PaymentRateLimitGuard`.

What passes `SubscriptionGuard`:
- Admins (`role === 'ADMIN'`), `@Public()` routes, and `@SkipSubscriptionCheck()` routes (`AuthController`, `OnboardingController`, `UserController`, `PaymentController`, `OndemandController`, `NotificationController`, `PortalHandoffController`, and profile avatar upload).
- All read methods (`GET`/`HEAD`/`OPTIONS`).
- Creating or replying to a `BILLING` ticket (replies check the ticket's stored category).
- `ACTIVE` **only when `paymentVerified` is true**, `TRIAL` while `trialEndsAt` is in the future, and `PAST_DUE` inside the 7-day `gracePeriodEndsAt` window (returns `X-Subscription-Warning` / `X-Grace-Period-Ends` headers).

Otherwise it throws **402 Payment Required** with `subscriptionStatus` in the body.

### Auth & Security

Cookie-first (`sameSite: 'lax'` in production, scoped via `COOKIE_DOMAIN=.zionstand.com`) with Bearer fallback for Expo/native. `AuthService` is the sole token issuer (dead `token.service.ts` has been removed). Refresh tokens are stored as SHA-256 digests and rotated atomically; `sessionVersion` revokes access tokens immediately. Google OAuth linking requires `payload.email_verified === true`.

**Auth cookies have exactly one scope: `COOKIE_DOMAIN`** — must match `Staxis-Frontend`'s `COOKIE_DOMAIN` exactly. Always use `setAuthCookies` / `clearAuthCookies` helpers (which also purge stale scopes).

Admin authorization has two layers: `AdminGuard` (`role === 'ADMIN'`) and `PositionGuard` + `@RequirePosition('SUPER_ADMIN', 'ADMIN')`. All privileged admin controllers (`AdminPlansController`, `AdminSeoController`, `AuditController` admin routes, `BroadcastController`, `AdminContactController`, `AdminOndemandController`, `DataRightsController`, etc.) enforce both guards.

`UploadController` requires authentication (`JwtAuthGuard`, plus `AdminGuard` on editor/cover uploads), enforces `userId === req.user.id` for profile avatars, validates 5 MB cap + JPEG/PNG/WebP magic bytes, and returns a sanitized `User` `select` (never password/refreshToken/OTP fields). `helmet()` is enabled globally in `main.ts`.

### Event-driven notifications

Services never write notifications directly; they emit `NOTIFICATION_EVENTS.EMIT` via `EventEmitter2`. `NotificationService.markAsRead` strictly scopes `companyId` to the caller's own company, and `PushService` scopes push-token deletion to `userId`.

### Scheduled jobs & On-Demand ISR Revalidation

- `SchedulerService` handles stale ticket auto-close (72h), trial/billing expiry, renewal reminders, and 90-day notification cleanup. Legacy `reconcileOnDemandPayments` (email+amount heuristic) has been **removed** — all reconciliation runs through `PaymentReconciliationModule`.
- `HolidayService` runs once daily at `08:00` `Africa/Lagos` (`0 8 * * *`).
- Frequent background crons share `BACKGROUND_WINDOW_MIN` (default `20`, `0` = off) via `isWindowTick()` (`src/utils/background-window.ts`). `GET /health` never touches the database.
- `RevalidateService` (`src/revalidate/`) sends non-blocking `POST ${FRONTEND_REVALIDATE_URL}` (`x-revalidate-secret`) on admin mutations to Plans, Blog, SEO, and Careers (no-op when env vars are unset).
- Always build frontend URLs in emails via `primaryFrontendUrl()` (`src/utils/frontend-url.ts`), never raw `process.env.FRONTEND_URL` (which may be comma-separated).

### Payments (Paystack)

`PaymentService` (`src/payment/payment.service.ts`) is only the public surface; each operation lives in a focused service beside it (checkout, settlement, subscription activation, bank transfer, renewals, subscription events, recurring settlement, receipts, pending payments). Add new logic to those or to a new service, not to the facade, and keep non-test files under 650 lines. Specs build the set through `createPaymentService` (`payment.spec-helper.ts`).

All new checkout references originate on the API (`Transaction.checkoutSnapshot` for subscriptions, `PaymentAttempt` for on-demand). Verify every payment server-side via `src/paystack/paystack-client.ts`; rely on unique `paystackRef` constraints and row locks for idempotency. `PaymentReconciliationModule` owns `/payment/webhook`, durable leased inbox processing, recovery, and receipt retries. See [PAYMENT_ROLLOUT.md](./PAYMENT_ROLLOUT.md).

### Domain notes & Portal Integration

- **Money is moving from `Float` naira to `BigInt` kobo (P3-03).** Each money column has a `*Minor` twin that a database trigger keeps in step; write only the `Float` column until the switch. Areas move their reads first: the service catalogue (`ServiceCategory`, `ServiceTask`) reads kobo through `src/ondemand/catalogue-prices.ts`. The twins are omitted from all results (`src/prisma/money-columns.ts`); later, move a model's writes to kobo, dropping its trigger and omit entry in the same change. A new money column needs its twin and trigger too.
- **Money is denormalized on purpose** on invoices, line items, and audit snapshots — don't refactor into live joins.
- **Guests are first-class** via `publicToken` magic links on `ServiceRequest` and `ServiceOrder`.
- **Portal bridge (`src/portal/`):** `PortalHandoffController` issues 60s SSO tokens; `PortalSyncController` exposes Bearer-secret-protected read-only sync routes; `PortalNotifyService` pushes `POST ${PORTAL_API_URL}/sync/staxis/companies/:id/paid` on first verified payment (implemented on `staxis-portal-backend`).
- **Phase 3 Merge Direction:** This NestJS + Prisma backend is the chosen unified backend core. Future Phase 3 work will convert `Float` money columns to `BigInt` kobo, consolidate onto a single NeonDB, switch email to Resend, and port Portal's TOTP MFA, 4-tier RBAC, Flutterwave, managed services/monitoring, and ITIL support desk (`SR-1001+`) into modular NestJS domains.

## Gotchas

- **`main.ts` resolves `.env` by file path** (`path.resolve(__dirname, '../../.env')`); `src/instrument.ts` initializes optional Sentry first (strictly no-op when `SENTRY_DSN` is unset).
- **`ValidationPipe` uses `whitelist` + `forbidNonWhitelisted`** — always use decorated DTO classes (or `@nestjs/mapped-types` `PartialType`), never raw TS `Partial<Dto>` or inline object types.
- **pnpm 10 Jest flags:** Use `pnpm exec jest --runInBand` (not `pnpm test -- --runInBand`, which forwards literal `--` to Jest in pnpm 10).
- **CORS** reads comma-separated `FRONTEND_URL`; **Request body limit** is 10 MB in `main.ts`; `README.md` is unmodified NestJS boilerplate.
- **Environment:** See `.env.production` for the full set, including optional `USE_PRISMA_MIGRATE`, `REVALIDATE_SECRET`, `FRONTEND_REVALIDATE_URL`, `SENTRY_DSN`, `BACKGROUND_WINDOW_MIN`, and `PORTAL_*`.

