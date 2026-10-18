# Paystack security review

Reviewed 10 October 2026. Scope: the local subscription Paystack backend and native checkout, plus the shared authentication and existing on-demand verification paths that affect payment security. This is a source review, not a penetration test or certification of the deployed environment. No secret values are included.

## Executive summary

The new mobile subscription flow has meaningful protections: authenticated server initialization, database-derived positive pricing, signed checkout metadata, server verification with Paystack, payer and currency checks, atomic subscription/transaction writes, unique-reference replay protection, hosted HTTPS checkout, and SecureStore for authentication tokens. A client-reported payment success cannot activate a subscription on its own.

It is not yet appropriate to describe the entire integration as fully hardened. There is no Paystack webhook handler in the reviewed source, an extractable mobile identifier bypasses the web anti-bot check, and the older on-demand verifier does not bind a successful charge to its intended payer/resource. Invoice recovery and request limits also need attention. The missing webhook is a settlement reliability gap, not evidence of an exploitable webhook currently deployed.

## High severity

### 1. The mobile anti-bot bypass depends on a public, extractable value

**Evidence:** `../Staxis-App/.env:2` is Git-tracked and defines a nonempty `EXPO_PUBLIC_MOBILE_APP_SECRET`; `../Staxis-App/src/lib/env.ts:3-5` reads it; `../Staxis-App/src/lib/api.ts:27-31` sends it as `x-app-secret`. `src/auth/auth.controller.ts:25-30`, `:80-82`, and `:107-109` accept that value to skip Turnstile for login and registration. No application rate-limiting guard was found in `src/app.module.ts:55` or the auth controller.

**Impact:** anyone extracting the application bundle or accessing this repository can identify as the native client and bypass the anti-bot challenge for account creation/login. This does not bypass password validation or payment JWT authorization, and it is not the Paystack secret key.

**Recommendation:** treat the identifier as public rather than an authentication boundary. Add server-side per-account/IP/device abuse controls and monitoring; evaluate platform attestation if stronger native-client assurance is needed. Remove secret-bearing local env files from tracking and rotate exposed values, but understand that rotation or Git-ignore alone cannot make a value shipped to every app user confidential. Expo explicitly documents that `EXPO_PUBLIC_` variables are readable in the compiled application. [Expo environment-variable security](https://docs.expo.dev/guides/environment-variables/#security-considerations).

### 2. Existing on-demand verification lacks payer, currency, and purchase binding

**Evidence:** `src/ondemand/ondemand-billing.service.ts:50-72` checks only successful provider status and amount. It does not check the provider reference, currency, customer identity or signed purchase metadata. `src/ondemand/ondemand.service.ts:358` and `:915` call it with only a reference and expected price, then assign the verified payment to the selected request/order.

**Impact:** someone who knows a successful, not-yet-recorded reference with the same amount can submit it against a different purchase they control. The shared unique `Transaction.paystackRef` prevents repeatedly recording the same payment, but does not prove who owns its first use or which resource it purchased. This is a pre-existing on-demand issue; the new signed mobile subscription path performs stronger checks.

**Recommendation:** initialize each purchase server-side and bind the reference to its payer, currency, purchase type, resource ID and authoritative amount. Apply the same verification and ownership checks across subscription and on-demand settlement. Paystack's verification response provides reference, currency, amount, customer and metadata. [Paystack transaction verification API](https://paystack.com/docs/api/transaction/#verify).

## Medium severity / settlement integrity

### 3. No independent Paystack webhook settlement path

**Evidence:** `src/payment/payment.controller.ts:8-44` exposes authenticated initialize, verify and checkout-context endpoints only. A search of `src` for webhook/signature handling found the unrelated Make.com audit webhook, but no `charge.success` or `x-paystack-signature` handler. `src/main.ts:15-19` does not preserve the raw request body for a Paystack signature check. Native confirmation depends on reopening/returning to the app in `../Staxis-App/src/hooks/use-payment-checkout.ts:29-55`, `:58-89`, and `:103-105`.

**Impact:** a paid transaction can remain absent from local billing history and leave access inactive until the client successfully requests verification. Lost app storage, uninstalling, a network failure, or never returning to the app can prevent automatic reconciliation.

**Recommendation:** add a dedicated HTTPS endpoint that verifies Paystack's HMAC-SHA512 signature against the exact raw body with a constant-time comparison before processing anything. Settle from trusted initialization state/provider metadata, recheck transaction identity/amount/currency, apply the same atomic idempotent settlement, and acknowledge only after durable acceptance; use a durable queue/outbox for slower side effects. Configure and test the endpoint in both Paystack environments, including invalid signatures, duplicate deliveries, worker failures and out-of-order events. The existing SHA256 checkout metadata signature is a separate application integrity mechanism and does not implement webhook authentication. [Paystack webhook guidance](https://paystack.com/docs/payments/webhooks/).

### 4. Invoice creation can fail permanently after subscription settlement

**Evidence:** `src/payment/payment.service.ts:479-547` atomically records the transaction/subscription; invoice creation occurs later at `:603-613`, and failure is only logged at `:633-635`. Reverification returns immediately for an existing transaction at `:305-315`, so it does not repair the missing invoice. `src/invoice/invoice.service.ts:44-65` creates the invoice independently.

**Impact:** a legitimate successful payment may activate access and create its transaction history row while its invoice remains missing. This is an accounting completeness issue rather than a way to forge a payment.

**Recommendation:** include the invoice row in the settlement transaction or persist a retryable outbox/reconciliation task there. Generate PDFs/send mail after commitment and make retries idempotent by reference. A duplicate-event response should remain successful while incomplete side effects are repaired.

### 5. Payment endpoints lack application-level abuse and upstream time limits

**Evidence:** `src/payment/payment.controller.ts:8-28` requires JWT but has no visible rate-limit policy; `src/payment/payment.service.ts:220-237` and `:269-277` call Paystack without a timeout/abort signal. `src/payment/dto/initialize-payment.dto.ts:9-17` and `src/payment/dto/verify-payment.dto.ts:13-21` lack explicit maximum plan count/reference length. The global body limit is 10 MB at `src/main.ts:17-19`. Edge-level controls may exist but were not inspected.

**Impact:** authenticated abuse or a degraded upstream can consume API capacity and provoke provider rate limits, delaying checkout for other users.

**Recommendation:** set bounded per-user/IP limits appropriate to initialize and verify, short upstream timeouts, safe retry handling, DTO length/count limits and alerting. Verify any reverse-proxy limits rather than assuming they exist.

## Protections verified in source

- **Credentials:** subscription calls read `PAYSTACK_SECRET_KEY` only on the backend (`src/payment/payment.service.ts:151-170`, `:220-235`, `:264-277`). No Paystack secret was found in the mobile payment files. Backend `.env` is ignored; tracked `.env.production` contains example markers for JWT/database/Paystack credentials, not evidence of live key leakage. Deployment secret access, rotation, log access and Git history were not audited.
- **Money and ownership:** server prices and positive safe minor-unit amount checks (`src/payment/payment.service.ts:173-203`); reference, NGN, positive amount and customer email checks (`:316-326`); signed mobile user/reference/plan/cycle/amount/mode binding (`:328-355`); current server-pricing checks for legacy dashboard checkout (`:373-416`). `VerifyPaymentDto.amount` also rejects zero (`src/payment/dto/verify-payment.dto.ts:23-25`). Hiding a zero-price button improves UX; these server checks are the security boundary.
- **Replay protection:** atomic transaction/subscription updates (`src/payment/payment.service.ts:479-547`), unique-reference race handling with company ownership (`:548-563`), and `prisma/schema.prisma:394` unique transaction reference.
- **Transport/card handling:** Paystack calls use HTTPS; the tracked native backend URL is HTTPS. Mobile checks exact HTTPS `checkout.paystack.com` before opening the system browser (`../Staxis-App/src/hooks/use-payment-checkout.ts:91-102`). Card entry occurs on hosted checkout; the app stores no card PAN/CVV in this flow.
- **Mobile storage:** JWT access/refresh tokens use SecureStore (`../Staxis-App/src/lib/token-storage.ts:1-24`), consistent with [Expo SecureStore](https://docs.expo.dev/versions/v56.0.0/sdk/securestore/). Pending checkout details use unencrypted AsyncStorage (`../Staxis-App/src/hooks/use-payment-checkout.ts:61-74`, `:114-119`) and include a checkout URL/reference and selected plans, but no card data or API keys. Altering them cannot bypass signed server validation. Minimize retention and consider moving checkout links to protected storage for local privacy.

## Limits and recommended order

First address public-identifier abuse controls and on-demand purchase binding. Add authenticated webhook settlement and invoice recovery next, followed by request limits/timeouts. Run realistic Paystack test-mode acceptance cases and inspect production TLS, Render environment secrets, configured webhook URL, access logs, dashboard roles and database permissions. This review did not charge a card, change provider configuration, examine production secrets, audit all dependencies, or implement fixes.
