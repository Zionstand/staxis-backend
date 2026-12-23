# Security remediation rollout

The user chose server-side account/IP limits without changing the mobile sign-in flow. The source fixes require the database changes below before the updated backend starts. No live database, deployment or production traffic was changed during this work.

## Database and deployment order

1. Back up the target database and compare its schema with `prisma/schema.prisma`.
2. Review and apply `prisma/security-hardening.sql` through the deployment process. It adds only five User fields and the shared AuthRateLimit table/index. The existing payment changes separately require Transaction.checkoutSnapshot; this script does not apply those changes.
3. The Docker build installs the pinned `pnpm@10.34.7` and runs `pnpm install --frozen-lockfile`; Prisma client generation runs through `postinstall`. The container entrypoint then runs `prisma db push` without `--accept-data-loss`. Review the schema against the backed-up target before rollout; if Prisma detects a change that could lose data, startup fails instead of accepting it. Deploy the backend before releasing the updated mobile app.
4. Configure trusted proxies as below, then test login, registration, recovery, refresh, logout and administrator ticket access in staging. Test limits with simultaneous requests against multiple API processes. No live PostgreSQL concurrency test was run locally (Docker daemon unavailable).

## Abuse policy

Every protected authentication request consumes a shared PostgreSQL IP budget (150 per 15 minutes), a route/IP budget, and, where applicable, an account budget. Login: 30/IP and 10/account; registration: 10/IP and 5/account; reset-code requests: 10/IP and 3/account; code verification and password reset: 30/IP and 10/account each; Google flows: 30/IP each; refresh: 100/IP. Account keys are trimmed/lowercased for counting, including nonexistent accounts. Successful attempts also count. All budgets use hashed keys and expire; a scheduled job removes old rows. An unavailable database fails closed. Rejections return 429 with Retry-After. Tune using real traffic, especially shared NAT/SSR deployments.

The recovery challenge additionally allows at most three sends per hour with a 60-second cooldown, and five failed guesses or in-flight verification/reset comparisons per hourly window (successful verify-code releases its reservation so the final reset can proceed). Resending does not reset guesses. Codes expire in ten minutes. Successful reset is atomic and one-time. Reset/password change revoke all existing access and refresh credentials and clear outstanding codes. Logout revokes the session version too. A successful new sign-in atomically advances the version, replacing the account's existing single-refresh session; a delayed logout from an older login cannot revoke the replacement. New refresh tokens have a random nonce and only their SHA-256 digests are stored; legacy plaintext records upgrade on refresh. Existing versionless JWTs remain valid at version zero until revocation/expiry.

`MOBILE_APP_SECRET` and `x-app-secret` no longer grant any exemption. Remove the obsolete value from deployment/EAS environments. Old app builds can still send it but receive the same limits. Turnstile is optional for all clients under the chosen server-limit policy; any supplied proof must validate. The browser can retain its widget, but the backend does not count it as a mandatory defense.

## Proxy configuration

On Render, rate limits are counted against `CF-Connecting-IP`, which Render's Cloudflare edge sets and a caller cannot override (`src/config/client-ip.ts`). Nothing needs configuring there. The rest of this section applies to other hosting; `CLIENT_IP_HEADER` can name a header that your own proxy always overwrites.

`TRUSTED_PROXY_CIDRS` is a comma-separated allowlist of the actual proxy addresses/CIDRs immediately upstream of the API. It defaults empty (socket address only). Do not use `true`, a hop count, or a broad public/private network as a shortcut. Restrict network access so only the intended proxies can reach the origin; have those proxies overwrite/clean forwarded headers. With a local cloudflared tunnel, trust only its actual loopback peer after confirming the forwarding headers; with nginx, trust its fixed network identity. Never read client-supplied forwarded-IP headers directly. Without correct configuration, users behind a proxy share its IP budget and may receive 429s.

See [Express proxy guidance](https://expressjs.com/en/guide/behind-proxies.html), [OWASP authentication throttling](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html#login-throttling), [OWASP password recovery](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html), and [PostgreSQL atomic upsert](https://www.postgresql.org/docs/current/sql-insert.html).

## Live deployment trigger

The production service auto-deploys from `master`. A push or merge to that branch can deploy these changes live, so complete the backup, schema review and staging gates before updating it. This is an operational trigger; this source work did not deploy or modify a live database.

## Device and staging gates

Verify real iOS/Android SecureStore behavior, logout during refresh, A-to-B account switching, password change forcing sign-in, legacy profile migration, and legacy pending-payment recovery. New pending payments retain only references outside SecureStore; legacy payloads remain recoverable in encrypted storage. If the OS rejects a legacy encrypted write, the original recovery data is retained for retry rather than destroyed. Verify the error path and retry on devices with real data. Keep the dependency exceptions in the mobile security report visible until upstream compatible fixes exist.
