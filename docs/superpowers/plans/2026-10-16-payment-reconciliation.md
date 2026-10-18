# Payment reconciliation implementation plan

> For agentic workers: execute with Luna subagents for the independent on-demand, subscription, and UI work. The primary thread owns shared schema/contracts, webhook/admin integration, review and final verification. Preserve all existing uncommitted work.

**Goal:** Bound server checkout, durable automatic reconciliation, customer cancellation, and an administrator payment ledger.

**Architecture:** Extend Nest/Prisma/Postgres using the existing scheduler. A minimal authenticated webhook inbox retries leased work. On-demand attempts and subscription agreements preserve bindings; unique references plus resource/company row locks protect financial settlement.

**Spec:** ../specs/2026-10-16-payment-reconciliation-design.md, approved by the user in conversation.

## Constraints and interfaces

- No live database/provider operation, deployment, commit or push. Provide reviewed additive SQL and staging instructions. Do not run db push.
- No dependency changes needed. Preserve prior zero-advisory backend graph and mobile backports.
- Shared client: src/paystack/paystack-client.ts exports initializePaystack, verifyPaystack, paystackRequest, assertCheckoutUrl, and PaystackTransaction. All requests have bounded timeouts and fixed provider origin.
- On-demand public endpoints: POST /services/{orders|requests}/:id/initialize and /services/{orders|requests}/track/:token/initialize. Return {reference, authorizationUrl, amount, currency}. Existing /pay takes {reference}. OndemandService.reconcilePayment(reference) settles a stored on-demand attempt for workers.
- Subscription: extend POST /payment/initialize with optional mode, bundleId, autoRenew. Existing mobile omissions stay supported. POST /payment/reconcile takes {reference} and resolves only an owned saved checkout. PaymentService.reconcileReference(reference) is trusted worker entry; reconcileSubscriptionEvent(event) accepts only authenticated inbox routing context.
- Billing management: GET /payment/renewal returns {agreements:[{id,status,autoRenew,cancellationPending,paidThrough,nextPaymentAt,description,canCancel}]}; POST /payment/renewal/:id/cancel requests provider-backed cancellation for an owned company. Do not expose provider tokens or full card data.
- Admin: GET /payment/admin/payments?status=&search=&page=&limit= returns {payments,total,page,limit}; POST /payment/admin/payments/:reference/recheck routes through shared reconciliation; PATCH /payment/admin/payments/:reference/resolve retains administrative closure audit. Contact details are admin-only.
- Inbox: PaystackWebhookInbox stores unique eventKey, eventType, optional reference, sanitized routing JSON, state, leaseToken/leaseUntil, attempts, nextAttemptAt, errorCode, processedAt and timestamps. Never store raw card payload/signatures.
- PaymentAttempt and BillingAgreement schema details are authoritative in prisma/schema.prisma. Parent adds/generates models before agents use them. On-demand settlement links PaymentAttempt.transactionId to its unique ledger entry.

## Review focus

1. Distinct successful references on one purchase retain accounting without double fulfillment.
2. Same-reference replay repairs missing invoice without changing entitlement twice.
3. Renewal cancellation races and unknown binding must never falsely display stopped charges.
4. Signed invoice routing and provider confirmation must bind recurring charges; amount/email alone are insufficient.
5. User/company switches, authorization failures and delayed responses must not reveal another customer's checkout or renewal data.

## Tasks

- [x] Parent: shared provider client and additive models/SQL, trust-boundary tests and request deadline/error handling; generated locally, no schema applied.
- [x] Luna on-demand plus parent cleanup: initialization, attempt-backed transactional ledger/invoice/outbox, worker entry, resource locks and separately locked guest-account provisioning; trust, review and repair regressions.
- [x] Luna subscriptions plus parent cleanup: server pricing/renewal plan validation, stored-checkout workers, atomic accounting, invoice-associated binding, recurring settlement, cancellation and retries. Parent fixed bundle arithmetic, owner-transfer accounting, initial-binding races and cancellation-before-payment access.
- [x] Parent: authenticated raw-byte durable webhooks, leases/retries, recent-checkout recovery, dispatcher, protected global admin ledger/recheck/closure and integration wiring.
- [x] Luna UI plus parent cleanup: all ten hosted checkout migrations, web/mobile renewal controls, admin page/navigation; parent fixed callback URL, authoritative billing refresh/state, strict errors/lint and dependency graph.
- [x] Automated verification and independent review: final 25 backend suites/258 tests, full backend lint/build and three tooling checks; mobile integrity/23 security-storage tests/eight billing checks/typecheck/scoped lint; web frozen install/patched consumer/ten checkout checks/typecheck/build/strict scoped lint. The parent reviewed and integrated the final retry changes and cleaned up the on-demand notification fixture.
- [ ] Visual/device/provider/database validation: local fake-data preview attempted, but browser webview/CDP commands timed out. PostgreSQL concurrency/restart, actual Paystack invoice/cycle fixtures and native device testing remain staging gates in PAYMENT_ROLLOUT.md.
- [x] Updated all three local nextSteps.md files and rollout/dependency reports. Backend full/prod audits are zero; web prod zero/full one tracked patched development advisory; mobile retains visible upstream alerts with maintained backports.
- [x] User decided: paid previous renewals continue until explicit Billing cancellation. Successful replacement does not automatically stop them.
- [x] Verify automatic Replaced closure of older matching unpaid retries, preservation of unrelated purchases, and late actual-charge reconciliation. Include delayed provider/local initialization, exact status CAS and expiry of unpaid provider-not-found polling. Already-paid active agreements stay enabled until explicit customer cancellation.

The user already approved this scope and execution through Luna subagents. Continue with implementation; ask only if a new material product or architectural decision is discovered.
