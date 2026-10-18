# AGENTS.md

Guidance for AI coding agents (Codex, Cursor, and others) working in `staxis-backend`.

## Read CLAUDE.md first

**[CLAUDE.md](./CLAUDE.md) is the single source of truth** for this repo's commands, architecture, and gotchas. This file is a thin pointer, deliberately kept short so the two don't drift apart. Do not duplicate architecture notes here — put them in CLAUDE.md.

## The five things that bite newcomers

Full detail is in CLAUDE.md; these are the ones that cause the most wasted time:

1. **Import Prisma from `generated/prisma/client` and `generated/prisma/enums`, never `@prisma/client`.** The client is generated into `generated/` (gitignored). If those imports don't resolve, run `pnpm exec prisma generate`.
2. **There are no migrations.** `entrypoint.sh` runs `prisma db push` on each container start without `--accept-data-loss`; Prisma refuses changes that require data loss unless explicitly allowed. Review schema diffs and back up with `make backup-db` before schema changes. `make migrate` is a no-op.
3. **`SubscriptionGuard` is global** (`APP_GUARD`), and the entitlement rule lives in `src/guards/subscription.util.ts`. Change the rule there so the guard and the `/user/subscription` endpoint stay in agreement.
4. **`ValidationPipe` runs with `whitelist` + `forbidNonWhitelisted`.** Any request field missing from its DTO is a 400, not a silent drop.
5. **`src/auth/token.service.ts` is dead code** signing with a different secret (`JWT_ACCESS_SECRET`) than the one `JwtStrategy` validates (`JWT_SECRET`). `AuthService` is the live path — build there.

## Conventions

- Package manager is **pnpm**, not npm or yarn.
- Import internal modules via the `src/...` path alias (also `emails/...`, `generated/...`), not deep relative paths.
- Emit notifications through `EventEmitter2` (`NOTIFICATION_EVENTS.EMIT`); never write `Notification` rows directly.
- Verify all payments server-side against Paystack and rely on the `paystackRef` unique constraints for idempotency. Never trust a client-reported success.
- Price/line-item snapshots on invoices and orders are frozen intentionally — don't refactor them into live joins.

## Before you commit

```bash
pnpm run lint
pnpm run build
```

The unit suite includes authentication, authorization, payment and recovery regression tests. Run `pnpm test -- --runInBand` alongside lint/build. The e2e suite requires configured services and a test database; unit success does not establish live database concurrency behavior. See `nextSteps.md` for the latest verified results.
