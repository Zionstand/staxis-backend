# Payment reconciliation rollout

This change binds new payments to a purchase created by the API. It retains every checkout attempt, verifies payments with Paystack, and records real successful charges even when a duplicate or changed purchase needs staff review. It does not migrate historical payments or issue refunds. Source changes and local verification do not configure a live provider or apply database changes.

## Release order

1. Back up the database, compare the deployed schema with `prisma/schema.prisma`, and review both additive scripts. Apply `prisma/security-hardening.sql` first and `prisma/payment-reconciliation.sql` second through the normal deployment process. The latter includes `Transaction.checkoutSnapshot` and five new tables. `IF NOT EXISTS` is not a schema compatibility check: verify any already-existing objects have the expected columns, types and constraints.
2. The Docker build installs the pinned `pnpm@10.34.7` with `pnpm install --frozen-lockfile`; its `postinstall` generates the Prisma client. Container startup runs `prisma db push` without `--accept-data-loss`. Review the complete schema change against the backed-up target before rollout. If Prisma detects a potentially destructive change, startup stops rather than accepting data loss; do not bypass that guard or deploy unrelated schema changes from a dirty checkout.
3. Configure `PAYSTACK_SECRET_KEY` and the allowed frontend origin consistently. Stage the API, web checkout callers and mobile billing changes together. Updated checkout callers must use API initialization and its returned hosted URL. Callbacks only request server verification. Old settled records remain readable; new unbound references cannot activate purchases. No historical backfill is required.
4. Configure the corresponding Paystack environment to deliver to HTTPS `POST /payment/webhook`. Verify the public route receives exact raw JSON bytes and `x-paystack-signature` without an upstream transformation. Confirm the scheduler is enabled on API instances. No extra queue service is required.
5. Complete the staging cases below before live rollout. No real payment, provider subscription cancellation or production message should be used for local testing.

## Customer behavior

Eligible single-plan monthly purchases retain automatic renewal. Bundles, multiple selected plans, and quarterly/annual purchases are one-time checkouts. The server verifies the configured provider plan's price, NGN currency and monthly interval before starting recurring checkout.

Mobile and web billing show the server's renewal state. **Stop automatic renewal** records cancellation intent before requesting provider disable. A failure or a subscription that is not bound yet remains visibly pending and is retried. Confirmed cancellation stops future renewal without shortening the paid access period, including an initial payment completed while its renewal cancellation was pending. Removing a payment method is a separate action and is not required for this cancellation flow. The API marks the current provider agreement with `isCurrent`; a newer unpaid checkout must not replace the active renewal summary. Existing provider identities remain available for cancellation when a new purchase replaces the company's current pointer; this is not a historical payment migration.

**Confirmed renewal policy:** a paid replacement purchase does not automatically stop an already-active previous renewal. Keep that agreement available in Billing until the customer explicitly stops it. A closed unused checkout is a separate case: it must not create a second ongoing renewal if its provider binding arrives late.

After a normal successful purchase, older matching unpaid retry attempts are automatically marked **Replaced**. Keep every reference and frozen purchase snapshot; exclude these closed attempts from the pending queue. Match purchase identity and frozen pricing, never amount alone, and leave unrelated purchases and administrative closures unchanged. This local closure does not cancel a hosted provider session or prove a provider failure. If a second real charge arrives, record it as Paid and reconcile the duplicate money rather than discarding it. Routine unused retries need no administrator review.

The administrator Payments page lists attempts and settled payments without duplicating an attempt once its ledger entry exists. Search and status/review filters, pagination, provider recheck and administrative closure support exception handling. Closing an attempt does not mark it paid, refund it, or prevent a genuinely successful later charge from reconciling. Contact links open the administrator's own call/email application; no outreach is sent automatically.

## Recovery and operations

The webhook acknowledges only after authenticating and storing minimal routing data. Workers claim expiring leases, reverify with Paystack, and commit financial state transactionally. A scheduled recovery scan also queues recent server-created unsettled checkouts, including Replaced references, when the browser callback or webhook is missing. That scan verifies existing references; it never creates another charge. It covers attempts from the preceding three days, with up to 30 scheduled checks per reference. Exhausted polling of an unpaid or provider-not-found checkout expires without inventing a payment or a review exception. Signed success events remain reviewable if their charge cannot be corroborated. Signed webhook work retries up to 12 times; mismatched/unbound payments require review sooner.

Use these read-only queries to monitor queues. They intentionally omit private checkout URLs, provider tokens and receipt payloads:

```sql
SELECT "state", "errorCode", count(*)
FROM "PaystackWebhookInbox"
GROUP BY "state", "errorCode" ORDER BY "state", "errorCode";

SELECT "reference", "eventType", "state", "attempts", "errorCode", "updatedAt"
FROM "PaystackWebhookInbox"
WHERE "state" IN ('REVIEW', 'RETRY')
ORDER BY "updatedAt" DESC LIMIT 100;

SELECT "reference", "kind", "state", "attempts", "errorCode", "updatedAt"
FROM "PaymentReceiptDelivery"
WHERE "state" IN ('FAILED', 'RETRY')
ORDER BY "updatedAt" DESC LIMIT 100;

SELECT "id", "companyId", "status", "cancelRequestedAt", "nextRetryAt", "lastErrorCode"
FROM "BillingAgreement"
WHERE "cancelRequestedAt" IS NOT NULL AND "cancelledAt" IS NULL;
```

For a bound payment, an authorized administrator can use **Recheck with Paystack**; that action is audited and uses the same settlement path. Investigate the binding or provider discrepancy before retrying mismatched work. Never fabricate a Paid status or bind an unknown charge by email/amount alone. After fixing a verified routing problem, an operator may reset the specific inbox row to `RETRY`, `attempts = 0`, `nextAttemptAt = CURRENT_TIMESTAMP`, `leaseToken = NULL`, `leaseUntil = NULL`, and `errorCode = NULL` through an approved database change. Avoid changing routing identity to force settlement.

Receipts have a separate durable queue. Financial settlement does not wait for PDF/email delivery. After correcting delivery configuration, an operator may reset a specific failed receipt row using the same retry fields. Receipt delivery is at least once: a process crash or timeout after mail acceptance can result in a duplicate email. Delivery retries do not grant access again. Restrict access to queue payloads because they contain receipt contact information.

## Required staging evidence

- Use a disposable PostgreSQL database with the additive schema. Run two API processes against it and exercise simultaneous same-reference callbacks/webhooks, two successful attempts on one order/request, retry after administrative closure, ownership/price changes, and rollback on invoice failure. Confirm exactly one ledger/invoice per reference and one fulfillment per purchase.
- Confirm that a successful retry closes only older matching unused attempts as Replaced. Unrelated purchases, newer attempts and administrative closures remain intact. Delay provider initialization and local checkout persistence across settlement; a replaced attempt must not return a stale checkout URL or revert to Failed. Then pay a replaced reference in test mode and confirm its real money is recorded for review without another fulfillment. Already-paid previous renewals must stay enabled until explicit Billing cancellation.
- Stop a worker after claiming a lease and during settlement; restart it and verify lease expiry, invoice repair and receipt recovery. Confirm queue failures remain visible and another API instance can continue processing.
- In Paystack test mode, capture an authenticated successful `invoice.update` fixture with its explicit transaction-reference/subscription association. The public guide illustrates `invoice.create`; its example alone does not establish the exact `invoice.update` shape. Unsupported or ambiguous events must stay in review and grant no renewal. Verify initial binding, renewal, duplicate/out-of-order invoices, changed provider plan and late charges after cancellation or a newer purchase.
- Confirm the provider's period boundaries, including `periodStart < paidThrough < periodEnd`, against actual monthly fixtures. Local tests prevent reversing an already-paid period end but do not establish whether every overlapping provider period is legitimate. Include a newer purchase committing between initial financial settlement and provider binding; the old binding must not replace the company's new subscription pointer.
- Test provider outage and cancellation before/after binding. Verify pending cancellation stays pending, confirmed cancellation preserves the paid period, and an existing company subscription can be cancelled without a historical payment migration.
- Test every web checkout path, guest token authorization, session/account switching, browser refresh/back navigation and mobile app closure before callback. Confirm provider success can reconcile without the client returning.
- Inspect the new Payments and billing controls on desktop/mobile sizes in the existing design. Confirm ADMIN/SUPER_ADMIN access and rejection for subscriber/MODERATOR accounts, no private provider credentials in browser responses, and no client-supplied totals or references accepted as authorization.

Local unit mocks do not establish PostgreSQL locking behavior, Paystack event compatibility or real device recovery. Keep the above deployment gates explicit in release evidence.

## Live deployment trigger

The production service auto-deploys from `master`. A push or merge to `master` can deploy this backend live, so complete the database backup/schema review and staging gates before updating that branch. This document records the release procedure; source verification alone does not mean a deployment or database change occurred.

## References

- [Paystack webhooks](https://paystack.com/docs/payments/webhooks/)
- [Paystack transaction API](https://paystack.com/docs/api/transaction/)
- [Paystack subscriptions](https://paystack.com/docs/payments/subscriptions/)
- [Paystack subscription management API](https://paystack.com/docs/api/subscription/)
- [Paystack duplicate-subscription errors](https://paystack.com/docs/api/errors/subscription/)
- [Nest raw request body](https://docs.nestjs.com/faq/raw-body)
