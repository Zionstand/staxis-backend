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

Database — **this project has no migrations directory**; the schema is applied with `db push`:

```bash
pnpm exec prisma generate                   # regenerate client after schema edits
pnpm exec prisma db push                    # apply schema to the database
pnpm exec prisma studio
```

Deployment uses the `Makefile` (Docker Compose + nginx + Certbot on the production server): `make deploy`, `make up`, `make rebuild`, `make logs-api`, `make shell-db`, `make backup-db`, `make ssl DOMAIN=… EMAIL=…`.

## Architecture

### Prisma client lives in `generated/`, not `@prisma/client`

`schema.prisma` sets `output = "../generated/prisma"` using the newer `prisma-client` generator. Import from the generated path, never from `@prisma/client`:

```ts
import { PrismaClient } from 'generated/prisma/client';
import { TicketStatus, Role } from 'generated/prisma/enums';
```

`generated/prisma` is **gitignored**, so a fresh clone has no client until `prisma generate` runs (the `postinstall` hook handles this). If imports from `generated/*` fail to resolve, run `pnpm exec prisma generate` first.

TypeScript path aliases (`tsconfig.json`): `src/*`, `emails/*`, `generated/*`. Internal imports use the `src/...` alias rather than deep relative paths.

`PrismaService` extends `PrismaClient` with a driver adapter (`@prisma/adapter-pg` over a `pg` Pool) and issues a `SELECT 1` on boot to warm a cold Neon compute endpoint.

### Schema is pushed, not migrated

`entrypoint.sh` runs `prisma db push` on **every container start**, without `--accept-data-loss`. The default push rejects changes that require data loss; startup then stops instead of discarding data. Review the schema change against the deployed database and take a backup (`make backup-db`) before rollout. There is no `prisma/migrations` directory, so `make migrate` (which calls `prisma migrate deploy`) has nothing to apply. The Docker build installs the pinned `pnpm@10.34.7` and uses `pnpm install --frozen-lockfile`.

### Global subscription gating

`SubscriptionGuard` is registered globally as an `APP_GUARD` in `app.module.ts`, so it evaluates on every route. The entitlement rule itself lives in `src/guards/subscription.util.ts` (`evaluateSubscription`) — deliberately a single source of truth shared by the guard (enforcement) and the `/user/subscription` endpoint (client UI gating). **Change the rule there, not in the guard**, or the server and client will disagree.

What passes the gate:

- Admins (`role === 'ADMIN'`), `@Public()` routes, and `@SkipSubscription()` routes (e.g. payment verification, so expired users can still pay).
- All read methods (`GET`/`HEAD`/`OPTIONS`).
- Creating or replying to a `BILLING` ticket — a customer must be able to open a ticket about the payment problem locking them out. Replies check the ticket's stored category, not the request body, so it can't be spoofed.
- `ACTIVE` **only when `paymentVerified` is true** (a new company defaults to `ACTIVE` with `paymentVerified: false`), `TRIAL` while `trialEndsAt` is in the future, and `PAST_DUE` inside the 7-day `gracePeriodEndsAt` window (allowed, plus `X-Subscription-Warning` / `X-Grace-Period-Ends` response headers).

Otherwise it throws **402 Payment Required** with `subscriptionStatus` in the body.

### Auth

Cookie-first with a Bearer fallback. `JwtStrategy` extracts `accessToken` from an HTTP-only cookie, then falls back to `Authorization: Bearer` for the Expo/native app which can't rely on cookies. `auth.controller.ts` sets `accessToken` and `refreshToken` cookies; live refresh tokens are stored as SHA-256 digests in `User.refreshToken` and rotated atomically on use. Legacy plaintext rows upgrade on refresh. Each login replaces the account's single refresh session by advancing `sessionVersion`; password change/reset and logout also revoke that version, checked by `JwtStrategy` on every access request. Shared database account/IP limits protect auth routes; the bundled mobile-secret bypass is retired. See [SECURITY_ROLLOUT.md](./SECURITY_ROLLOUT.md) for schema, proxy and release requirements.

**Auth cookies have exactly one scope, and it is `COOKIE_DOMAIN`.** A cookie's `Domain` is part of its identity, so `accessToken` on `.zionstand.com` and `accessToken` host-only on `api-staxis.zionstand.com` are two different cookies — the browser sends both, `cookie-parser` keeps only the first and drops the rest, and `clearCookie` can only delete the scope it names. Writers that disagree therefore produce a stale duplicate that permanently shadows freshly issued tokens and that the app is incapable of deleting: the user signs in, gets bounced back to `/auth`, and the only escape is clearing site data. The frontend's Google callback route (`app/api/auth/callback/google/route.ts`) reads the same `COOKIE_DOMAIN` — **both sides must agree**.

Never call `res.cookie`/`res.clearCookie` for auth cookies directly. Go through the controller's `setAuthCookies` / `clearAuthCookies` helpers, which also purge `AuthService.getStaleCookieScopes()` so browsers still holding a mis-scoped duplicate self-heal on their next login instead of staying locked out.

Guard order matters and is applied per-controller: `@UseGuards(JwtAuthGuard, SubscriptionGuard)` — `JwtAuthGuard` populates `req.user` first, which `SubscriptionGuard` then reads.

Admin authorization has two layers: `AdminGuard` (`role === 'ADMIN'`) and `PositionGuard` + `@RequirePosition('SUPER_ADMIN', 'ADMIN')`, which reads `user.adminPosition` (`SUPER_ADMIN | ADMIN | MODERATOR`, from the `Admin` record and embedded in the JWT).

**Two token implementations exist and diverge.** `AuthService` is the live path and signs access tokens with `JWT_SECRET` — the only secret `JwtStrategy` validates against. `src/auth/token.service.ts` signs with `JWT_ACCESS_SECRET` but is **not injected anywhere** (only registered/exported in `AuthModule`); it is effectively dead code. The two env vars hold the same value today, which masks the mismatch — rotating one without the other would break any code that starts using `TokenService`. Prefer `AuthService`; delete or reconcile `TokenService` rather than building on it.

### Event-driven notifications

Services never write notifications directly. They emit through `EventEmitter2`:

```ts
this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, { type, title, message, userId, companyId, metadata });
```

`NotificationListener` (`@OnEvent(..., { async: true })`) catches it and calls `NotificationService`, which persists the row and fans out Expo push via `PushService` to the user's `PushToken` records. Failures are logged, not thrown — notification delivery never breaks the originating request. Add new types to the `NotificationType` enum in `schema.prisma` **and** `src/notification/enums/notification-type.enum.ts`.

Notifications target either a user (`userId`) or a whole company (`companyId`), per `recipientType`.

### Scheduled jobs

`SchedulerService` (`@nestjs/schedule` crons) drives lifecycle state: auto-closing tickets idle for 72h (2 AM), expiring trials into a 7-day grace period with 7/3-day warning emails (8 AM), and cleaning up notifications older than 90 days. These are the writers that flip `SubStatus` — `evaluateSubscription` re-checks the same conditions as defense in depth, so don't assume the cron has run.

**Scheduled work shares one clock (`BACKGROUND_WINDOW_MIN`, default 20, 0 = off).** A free Neon database sleeps after 5 idle minutes and only counts compute while awake, so a job that queries every minute keeps it awake all month. The per-minute payment recovery job, the rate-limit cleanup and the on-demand reconciliation still fire on their cron but return at once unless `isWindowTick()` (`src/utils/background-window.ts`) says it is a window boundary, so the database wakes once per window. A Paystack webhook runs payment recovery immediately (`PAYMENT_RECOVERY` token in `PaystackWebhookController`), so payments and receipts do not wait for a window. Any new frequent cron must gate itself the same way (`isWindowTick(new Date(), undefined, ownEveryMin)` keeps its own cadence when the window is off). `GET /health` never touches the database: point Render's health check and uptime monitors at it, not at a route that queries.

### Payments (Paystack)

All new checkout references originate on the API. Subscriptions save a private `Transaction.checkoutSnapshot`; on-demand orders/requests save a `PaymentAttempt` with frozen purchase, payer and minor-unit totals. The shared client in `src/paystack/paystack-client.ts` initializes hosted checkout and verifies Paystack responses. Never trust a client-reported success, total or arbitrary reference. Unique `paystackRef` constraints and resource/company row locks protect financial settlement; ledger, invoice and durable receipt-delivery records commit together. A second real charge on an already fulfilled/changed purchase is retained for review without another fulfillment.

`PaymentReconciliationModule` exposes the raw-body HMAC-authenticated `/payment/webhook`, durable leased inbox processing, recent-checkout recovery, and the ADMIN/SUPER_ADMIN global payment ledger. The existing scheduler runs bounded batches; no extra queue service is used. Customer `/payment/renewal` routes manage owned agreements and cancellation intent, preserving paid access. Automatic renewal is restricted to eligible single-plan monthly purchases; initial/recurring binding requires an explicit authenticated invoice-reference/subscription association corroborated with provider verification. Unsupported event shapes stay in review. Receipt delivery has its own retry queue and must never grant entitlement.

Already-paid previous renewals remain enabled until explicit customer cancellation in Billing. A successful purchase closes only older matching unused checkout retries as `Replaced`; matching includes frozen purchase identity and pricing, not amount alone. Keep all references reconcilable for late actual charges. Closed unused retries do not need routine admin review, and delayed provider initialization must not return a checkout URL after closure wins. Follow `PAYMENT_ROLLOUT.md` for staging gates.

Production auto-deploys from `master`; changes pushed or merged there can reach the live service. Review the schema and rollout notes before that trigger. Read [PAYMENT_ROLLOUT.md](./PAYMENT_ROLLOUT.md) before deploying: apply the reviewed additive schema first, coordinate web/mobile callers, configure the webhook and complete PostgreSQL/Paystack test-mode gates. Startup schema sync does not accept data loss, but it is not a substitute for the documented backup, schema review, and release sequencing.

### Domain notes

- **Money is denormalized on purpose.** `ServiceRequestItem`, `ServiceOrderItem`, `Invoice.planNames`, `Invoice.lineItems`, and `AuditAnswer.scoreSnapshot` freeze values at transaction time. Don't "fix" them to join against live catalogue rows — a later price change must not rewrite history.
- **Guests are first-class.** `ServiceRequest` and `ServiceOrder` allow null `userId`/`companyId` with inline `guest*` contact fields and a `publicToken` magic link, so a lead can view, approve, and pay before an account exists.
- **Plans are DB-driven, not hardcoded.** `Track` → `Plan` → `Bundle`/`BundlePlan`, with comparison-table rows in `TrackFeature`/`TrackFeatureValue`, all admin-managed. `Company.plan` (`PlanType` enum) is legacy; `Company.selectedPlans` (array of Plan UUIDs) is current.
- **Audit tool** scores leads (`AuditQuestion`/`AuditOption`) and maps score percentages to plan recommendations through admin-configured `AuditTrackThreshold` ranges.

### Routes

Public/subscriber: `/auth`, `/user`, `/onboarding`, `/payment`, `/tickets`, `/notifications`, `/upload`, `/plans`, `/bundles`, `/services`, `/audit`, `/seo`, `/broadcast`, and blog routes (root-level `@Controller()`).
Admin: `/admin`, `/admin/plans`, `/admin/services`, `/admin/seo`.

### External services

Cloudflare R2 via the AWS S3 SDK (`region: 'auto'`, R2 endpoint) for uploads; Mailjet for transactional mail with templates in `emails/`; `pdfkit` for invoice PDFs; Expo Server SDK for push; Google OAuth; Paystack.

## Gotchas

- **`main.ts` resolves `.env` by file path**, not CWD: `path.resolve(__dirname, '../../.env')`. Since `tsconfig` sets `rootDir: "."`, `src/main.ts` compiles to `dist/src/main.js`, so this lands on `staxis-backend/.env`. Changing `rootDir`/`outDir` silently breaks env loading.
- **`ValidationPipe` uses `whitelist` + `forbidNonWhitelisted`**, so any field not declared in a DTO is a 400, not silently dropped. Every new request field needs a decorated DTO property.
- **CORS** allows the comma-separated `FRONTEND_URL` list; in non-production it also allows localhost and private LAN IPs on any port so Expo Go on a physical device works. Adding an origin means editing `FRONTEND_URL`, not the code.
- **Legacy `careplus` naming** persists in `docker-compose.yml`, the `Makefile` (`careplus_api`, `careplus_postgres`), and DB credential defaults. It refers to this project — don't rename container names casually.
- The `README.md` is unmodified NestJS boilerplate and describes nothing about this project. Ignore it.
- Request body limit is raised to 10 MB in `main.ts`.

## Environment

`.env` is gitignored; `.env.production` documents the full set. Required: `DATABASE_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_EXPIRES_IN`, `FRONTEND_URL`, `COOKIE_DOMAIN` (auth cookie scope — must match the frontend's; see Auth), `PORT`, `NODE_ENV`, `PAYSTACK_SECRET_KEY`, `MAILJET_API_PUBLIC_KEY`, `MAILJET_API_PRIVATE_KEY`, `SENDER_EMAIL_ADDRESS`, `ADMIN_EMAIL_ADDRESS`, `SUPPORT_EMAIL_ADDRESS`, `SUPPORT_PHONE_NUMBER`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ACCESS_KEY_ID`, `CLOUDFLARE_SECRET_ACCESS_KEY`, `CLOUDFLARE_BUCKET_NAME`, `CLOUDFLARE_PUBLIC_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TURNSTILE_SECRET_KEY`, `MAKECOM_WEBHOOK_URL`.
