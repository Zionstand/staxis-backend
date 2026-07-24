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
pnpm install              # runs `prisma generate` via postinstall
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

`entrypoint.sh` runs `prisma db push --accept-data-loss` on **every container start**. There is no `prisma/migrations` directory, so `make migrate` (which calls `prisma migrate deploy`) has nothing to apply. Treat schema changes as destructive-by-default in this setup: a rename or type change can drop production columns on the next deploy. Back up first (`make backup-db`).

### Global subscription gating

`SubscriptionGuard` is registered globally as an `APP_GUARD` in `app.module.ts`, so it evaluates on every route. The entitlement rule itself lives in `src/guards/subscription.util.ts` (`evaluateSubscription`) — deliberately a single source of truth shared by the guard (enforcement) and the `/user/subscription` endpoint (client UI gating). **Change the rule there, not in the guard**, or the server and client will disagree.

What passes the gate:

- Admins (`role === 'ADMIN'`), `@Public()` routes, and `@SkipSubscription()` routes (e.g. payment verification, so expired users can still pay).
- All read methods (`GET`/`HEAD`/`OPTIONS`).
- Creating or replying to a `BILLING` ticket — a customer must be able to open a ticket about the payment problem locking them out. Replies check the ticket's stored category, not the request body, so it can't be spoofed.
- `ACTIVE` **only when `paymentVerified` is true** (a new company defaults to `ACTIVE` with `paymentVerified: false`), `TRIAL` while `trialEndsAt` is in the future, and `PAST_DUE` inside the 7-day `gracePeriodEndsAt` window (allowed, plus `X-Subscription-Warning` / `X-Grace-Period-Ends` response headers).

Otherwise it throws **402 Payment Required** with `subscriptionStatus` in the body.

### Auth

Cookie-first with a Bearer fallback. `JwtStrategy` extracts `accessToken` from an HTTP-only cookie, then falls back to `Authorization: Bearer` for the Expo/native app which can't rely on cookies. `auth.controller.ts` sets `accessToken` and `refreshToken` cookies; refresh tokens are bcrypt-hashed into `User.refreshToken` and rotated on use.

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

### Payments (Paystack)

The client obtains a reference, then the server verifies it against `https://api.paystack.co/transaction/verify/:ref` with `PAYSTACK_SECRET_KEY` before granting anything. Never trust a client-reported success. Idempotency comes from `@unique` constraints on `Transaction.paystackRef`, `Invoice.paystackRef`, and `ServiceOrder.paystackRef` — verification re-checks for an existing row and returns `alreadyProcessed` instead of double-crediting. Both `payment.service.ts` (subscriptions) and `ondemand.service.ts` (orders/requests) implement this independently.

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
