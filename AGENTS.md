# AGENTS.md

Guidance for AI coding agents (Codex, Cursor, and others) working in `staxis-backend`.

## Read CLAUDE.md first

**[CLAUDE.md](./CLAUDE.md) is the single source of truth** for this repo's commands, architecture, and gotchas. This file is a thin pointer, deliberately kept short so the two don't drift apart. Do not duplicate architecture notes here — put them in CLAUDE.md.

## The five things that bite newcomers

Full detail is in CLAUDE.md; these are the ones that cause the most wasted time:

1. **Import Prisma from `generated/prisma/client` and `generated/prisma/enums`, never `@prisma/client`.** The client is generated into `generated/` (gitignored). If those imports don't resolve, run `pnpm exec prisma generate`.
2. **Prisma migrations live in `prisma/migrations/` with safe `USE_PRISMA_MIGRATE` rollout.** `entrypoint.sh` runs `prisma migrate deploy` when `USE_PRISMA_MIGRATE=true`, falling back to `prisma db push` (never `--accept-data-loss`) until production Neon is baselined via `pnpm exec prisma migrate resolve --applied 0_init`.
3. **Global guard pipeline is `JwtAuthGuard` → `SubscriptionGuard` → `ThrottlerGuard` (`APP_GUARD`).** Every intentionally unauthenticated route MUST carry `@Public()`. The subscription entitlement rule lives in `src/guards/subscription.util.ts` — change it there so the guard and `/user/subscription` stay in sync.
4. **`ValidationPipe` runs with `whitelist` + `forbidNonWhitelisted`.** Always use decorated DTO classes (or `@nestjs/mapped-types` `PartialType`), never inline TS object types.
5. **`AuthService` is the sole token issuer** (`src/auth/token.service.ts` has been removed). Production auth cookies use `sameSite: 'lax'` scoped to `COOKIE_DOMAIN`.

## Conventions

- Package manager is **pnpm**, not npm or yarn.
- Import internal modules via the `src/...` path alias (also `emails/...`, `generated/...`), not deep relative paths.
- Emit notifications through `EventEmitter2` (`NOTIFICATION_EVENTS.EMIT`); never write `Notification` rows directly.
- Verify all payments server-side against Paystack and rely on the `paystackRef` unique constraints for idempotency. Never trust a client-reported success.
- Price/line-item snapshots on invoices and orders are frozen intentionally — don't refactor them into live joins.
- See [docs/PHASE_3_MERGE_BLUEPRINT.md](./docs/PHASE_3_MERGE_BLUEPRINT.md) for the approved Phase 3 plan to merge `staxis-portal-backend` into this NestJS + Prisma core.

## Before you commit

```bash
pnpm run lint
pnpm run build
pnpm exec jest --runInBand
pnpm run test:dependencies
node scripts/check-entrypoint.test.cjs
```

Note: in pnpm 10, run `pnpm exec jest --runInBand` (not `pnpm test -- --runInBand`). The e2e suite requires configured services and a test database; unit success does not establish live database concurrency behavior.
