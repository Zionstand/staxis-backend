# Payment binding and durable reconciliation

Status: approved in conversation on 16 October 2026, with the cancellation and administration requirements below. Implement forward from the updated flow; the user has no historical-payment reconciliation requirement.

## Intended outcome

Complete the security cleanup by ensuring a Paystack charge can settle only its server-authorized purchase. Successful payments must reconcile even if the browser or mobile app never returns. Keep existing mobile checkout, subscription ordering, saved attempts, guest access controls, and the current web design. No live deployment, provider configuration change, or database mutation is part of this source change.

## Recommended approach

Extend the current server initialization and verification flows. Add durable on-demand payment attempts and a PostgreSQL webhook inbox, using the existing scheduler for retry processing. This keeps deployment on the current Nest/Prisma/Postgres stack. A new external queue is unnecessary for this volume and would add another operational dependency. Synchronous webhook settlement alone does not meet the restart/retry requirement.

## Trust boundaries

- Only the API chooses references, prices, currency, purchase identity, and payer identity from authenticated ownership or the existing guest token lookup.
- Record the exact reference, resource kind/id, payer email, amount in minor units, and NGN currency before returning a hosted checkout URL. Attempts do not grant access.
- Verification checks successful provider status, exact reference, positive safe integer amount, currency, and payer email against the stored attempt. Provider metadata is corroborating evidence, never a substitute for stored purchase binding.
- New unbound legacy references cannot automatically activate a purchase. Keep the existing ledger for previously settled payments. Already-charged legacy attempts need manual reconciliation; do not label them unpaid or request another charge automatically.
- Accept hosted checkout URLs only with the exact HTTPS checkout.paystack.com host. Callback destinations are fixed server paths under the configured frontend origin.

## On-demand attempts

Add a PaymentAttempt model for on-demand orders and invoiced requests. Keep every initialized attempt addressable by a unique reference, including attempts superseded by a retry. Snapshot price and payer at initialization. Authorization remains the current account owner/company rule or the resource's guest token; attempts are never discoverable by arbitrary id alone.

Add POST initialize endpoints alongside each existing /pay endpoint:

- /services/orders/:id/initialize and /services/orders/track/:token/initialize
- /services/requests/:id/initialize and /services/requests/track/:token/initialize

All return { reference, authorizationUrl, amount, currency }. Keep the existing /pay body { reference }. Both that callback and webhook processing resolve and settle the same stored attempt. Serialize settlement on the resource row and enforce unique-reference ledger writes inside the same database transaction. If another attempt already fulfilled the purchase, retain a later real charge as paid-for-review without creating a second fulfillment. A distinct successful bound reference always receives its own immutable payment ledger row and receipt/invoice record, including when the resource was already fulfilled, cancelled, or changed. Record why it requires human review; do not reactivate the purchase or issue an automatic refund. Repeated delivery of the same reference repairs/reuses those records and never records a second payment. Receipt/email failures cannot lose the payment record.

## Subscriptions and web compatibility

Extend /payment/initialize to accept validated replace/merge mode and an optional bundle id. Resolve bundle membership, discount, plan prices, and optional recurring plan code on the server. Preserve the mobile defaults when the optional fields are omitted. Store the signed selection and immutable totals in the existing private checkoutSnapshot, then have verification and webhook settlement reconstruct the DTO from that stored snapshot.

Migrate all four web subscription checkout callers (including onboarding PlanForm and standalone checkout) and six on-demand checkout callers from client-generated InlineJS references to server initialization and the returned hosted checkout URL. Preserve their markup/classes, loading/error behavior, and receipt/status views. Callback query parameters trigger server verification; their presence never proves payment. Recover payment without a callback through the inbox worker. Keep cookie credentials and ownership checks.

The user confirmed automatic renewal only for the existing eligible single-plan monthly flow. Bundles/multi-plan selections remain one-time purchases. Send a server-resolved Paystack plan code only for an eligible purchase. Verify the provider plan's amount/currency/interval before initialization because Paystack plan initialization overrides the submitted amount. A recurring payment requires a previously verified subscription binding, exact provider subscription/customer/plan identity and expected amount/currency. Unknown or ambiguous renewals remain in review; never match an arbitrary charge by amount/email alone. Old/superseded subscriptions must not overwrite a newer manual purchase. Recurring charges use provider billing-cycle times to avoid duplicate or out-of-order extension.

The initial recurring binding must link the provider subscription code to the exact verified initial reference and its frozen server checkout. Use an authenticated invoice event that explicitly associates that reference and subscription code, corroborated by the provider subscription fetch (customer, plan, amount, currency and authorization identity). A subscription.create event alone, or a customer/email/amount match, is insufficient. Later recurring settlement requires the same explicit invoice-reference/subscription association plus fresh transaction verification and the stored active binding. Preserve only that necessary signed routing data in the inbox. If fields or association are absent, ambiguous, or not corroborated, retain the event/payment for operator reconciliation and grant no renewal. The official subscription guide illustrates an invoice.create payload and describes invoice.update semantically; obtain a Paystack test-mode invoice.update fixture before depending on its exact schema. Implement parsers that reject unsupported shapes rather than guessing fields. This is a staging integration gate, not a claim that transaction verification always returns a subscription code.

## Webhook inbox

Expose POST /payment/webhook without JWT, exempt from subscription entitlement. Preserve raw request bytes at the Express JSON parser. Validate x-paystack-signature as a strict 128-character hexadecimal HMAC-SHA512 of those exact bytes using PAYSTACK_SECRET_KEY and timingSafeEqual before processing payload fields.

Durably insert a minimal event identity/reference and routing data with a unique event key before returning 200. Do not persist full customer/card payloads or signatures. Ignore unsupported signed event types explicitly. Reject malformed/invalid signatures and fail with a retryable server response if the database insert fails.

The existing scheduler claims due inbox rows with an atomic compare-and-set lease. A worker re-verifies each reference with Paystack and dispatches to subscription or on-demand settlement; it never trusts an event's claimed success alone. A crash leaves an expiring lease and a subsequent retry. Deduplicate deliveries and financial writes independently. Bound network calls and each worker batch. Persist retries and sanitized failure classifications, with terminal review for unbound/mismatched payments. Provide a documented operator query and replay procedure; do not automatically refund, cancel a provider subscription, or issue credits.

## Invoice durability

The financial reconciliation invariant is: each successfully verified bound reference has exactly one payment ledger row and its required invoice/receipt row, whether it activates a purchase or requires review. Create both rows atomically with settlement. PDF and email delivery occur after that transaction; their failure does not roll back money or entitlement. Keep durable receipt-delivery retry state separately from entitlement so delivery retries cannot activate a purchase again.

For existing Paid rows from the previous implementation, duplicate callbacks and inbox retries must explicitly check for and repair a missing invoice by unique paystackRef before returning a reconciled result. The inbox row stays pending/retry until the ledger and invoice invariant holds; a preexisting Paid status does not bypass repair. Callback settlement must either commit both rows or durably enqueue that same repair in the settlement transaction. Only then can it report financial completion. Exhausted retries remain visible as failed/review work, with a documented operator replay path; they are never silently marked processed.

## Validation

- Regression tests reject swapped purchase references, wrong payer/currency/amount/reference, unbound attempts, and invalid statuses.
- Duplicate, concurrent, late, and out-of-order callbacks/webhooks settle financial state once and preserve newer subscriptions.
- Signature tests use exact raw-byte fixtures, altered spacing, malformed headers, absent body, and database insertion failure.
- Inbox tests cover dedupe, lease competition, lease expiry, retry backoff, permanent review and worker restart.
- Subscription tests retain saved-checkout hiding/resolution/late-payment rules, add merge and bundle server pricing, and exercise any confirmed recurring policy.
- Consumer tests cover hosted URL validation and callback recovery; run backend unit/lint/build and web typecheck/build. Preserve existing UI markup and inspect affected pages where available.
- Stage PostgreSQL race/restart cases and Paystack test-mode callbacks/webhooks/device recovery before live rollout. Local mocks cannot prove live database concurrency or provider behavior.

## Rollout

Ship a reviewed additive SQL file for new tables/columns and regenerate Prisma locally. Back up and apply it through the approved deployment process before updated API instances start. Never invoke the repository's existing db push --accept-data-loss. Coordinate the web caller change with binding enforcement and hold in-flight legacy payments for review. Configure and test the webhook URL in the corresponding Paystack environment after staging verification.

## Verified external references

- [Paystack webhooks](https://paystack.com/docs/payments/webhooks/): raw-payload HMAC-SHA512 signatures, acknowledgment and delivery retries.
- [Paystack subscriptions](https://paystack.com/docs/payments/subscriptions/): plan-code initialization overrides amount; recurring invoice/charge events.
- [Paystack transaction API](https://paystack.com/docs/api/transaction/): server initialization and transaction verification.
- [Nest raw request body](https://docs.nestjs.com/faq/raw-body): raw-body preservation and parser configuration.

## Confirmed customer and admin behavior

The user approved the overall flow and retaining every checkout attempt. Apply strict binding to new initialization; do not add a historical backfill project or grandfather an insecure new reference. Previously settled rows remain readable and idempotent.

Eligible single-plan monthly subscription purchases renew automatically, with clear checkout copy. The mobile and web billing screens show renewal state and a Stop automatic renewal action. Disable renewal with Paystack on the server, persist the result, and keep paid access through the current period. Do not claim cancellation completed when the provider call failed or the subscription binding is still pending; retain a durable cancellation request for retry. Repeated cancellation is idempotent. Payment-method management is distinct: do not label card removal as cancellation or store card secrets. Bundles, multi-plan selections and quarterly/annual one-time prepayments keep the existing behavior unless explicitly made recurring in a later change.

Add a global administrator Payments page in the existing dashboard style, protected for ADMIN/SUPER_ADMIN. Show all attempt/ledger entries with pagination, search and status/review filters, references, dates, purchase/company, amounts and customer contact details. Do not duplicate an attempt after its ledger row exists. Provider recheck uses the same reconciliation path and records an audit actor/time/result; it cannot manually fabricate payment success. Pending/hidden/resolved/failed attempts remain eligible for a subsequently verified successful charge. Contact links support the administrator's own call/email workflow; this implementation sends no unsolicited outreach. Existing per-subscriber payment audit/resolution remains available.

Public product references support the cancellation UX, not claims about private admin infrastructure: [Spotify cancellation](https://support.spotify.com/us/article/cancel-premium/), [ChatGPT cancellation](https://help.openai.com/en/articles/7232927-canceling-your-chatgpt-subscription), [OpenAI payment-method removal](https://help.openai.com/en/articles/12362718-removing-a-payment-method). Paystack exposes [subscription disable and management APIs](https://paystack.com/docs/api/subscription/).

Confirmed follow-up: keep an already-paid previous renewal running until the customer explicitly stops it in Billing. Preserve its provider identity and do not automatically cancel it when a different purchase succeeds. Separately, close older identical unpaid retry attempts as Replaced after a normal successful purchase, matching frozen identity/pricing and keeping unrelated purchases possible. Retain all references, administrative notes and eligibility for later verified success. Routine unpaid duplicates do not require review; a second actual charge still does. An unused replaced checkout must not acquire an ongoing duplicate renewal through late binding. The implementation and automated evidence are in the plan and `PAYMENT_ROLLOUT.md`; staging/provider/device/visual gates remain explicit.
