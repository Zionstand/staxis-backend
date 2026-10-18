-- Additive source-only rollout. Review/backup the target database before applying.
-- Apply after the earlier security-hardening.sql.
-- No existing payment, entitlement or card data is rewritten by this script.
BEGIN;

ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "checkoutSnapshot" JSONB;

CREATE TABLE IF NOT EXISTS "PaymentAttempt" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "reference" TEXT NOT NULL UNIQUE,
  "kind" TEXT NOT NULL,
  "resourceId" TEXT NOT NULL,
  "ownerUserId" TEXT,
  "companyId" TEXT,
  "payerEmail" TEXT NOT NULL,
  "payerName" TEXT,
  "payerPhone" TEXT,
  "description" TEXT NOT NULL,
  "amountMinor" BIGINT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'NGN',
  "authorizationUrl" TEXT,
  "status" TEXT NOT NULL DEFAULT 'Pending',
  "requiresReview" BOOLEAN NOT NULL DEFAULT false,
  "reviewReason" TEXT,
  "resolution" JSONB,
  "snapshot" JSONB NOT NULL,
  "paidAt" TIMESTAMP(3),
  "transactionId" TEXT UNIQUE REFERENCES "Transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "PaymentAttempt_kind_resourceId_idx" ON "PaymentAttempt"("kind", "resourceId");
CREATE INDEX IF NOT EXISTS "PaymentAttempt_status_createdAt_idx" ON "PaymentAttempt"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "PaymentAttempt_companyId_idx" ON "PaymentAttempt"("companyId");

CREATE TABLE IF NOT EXISTS "BillingAgreement" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "companyId" TEXT NOT NULL REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "ownerUserId" TEXT NOT NULL,
  "checkoutReference" TEXT NOT NULL UNIQUE,
  "description" TEXT NOT NULL,
  "amountMinor" BIGINT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'NGN',
  "planCode" TEXT NOT NULL,
  "subscriptionCode" TEXT UNIQUE,
  "customerCode" TEXT,
  "authorizationSignature" TEXT,
  "checkoutSnapshot" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "autoRenew" BOOLEAN NOT NULL DEFAULT true,
  "cancelRequestedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "nextPaymentAt" TIMESTAMP(3),
  "paidThrough" TIMESTAMP(3),
  "lastPaidAt" TIMESTAMP(3),
  "nextRetryAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "BillingAgreement_companyId_createdAt_idx" ON "BillingAgreement"("companyId", "createdAt");
CREATE INDEX IF NOT EXISTS "BillingAgreement_status_nextRetryAt_idx" ON "BillingAgreement"("status", "nextRetryAt");

CREATE TABLE IF NOT EXISTS "PaystackWebhookInbox" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "eventKey" TEXT NOT NULL UNIQUE,
  "eventType" TEXT NOT NULL,
  "reference" TEXT,
  "routing" JSONB NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseToken" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "errorCode" TEXT,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "PaystackWebhookInbox_state_nextAttemptAt_idx" ON "PaystackWebhookInbox"("state", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "PaystackWebhookInbox_reference_idx" ON "PaystackWebhookInbox"("reference");

CREATE TABLE IF NOT EXISTS "PaymentReviewAction" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "reference" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "note" TEXT,
  "result" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "PaymentReviewAction_reference_createdAt_idx" ON "PaymentReviewAction"("reference", "createdAt");

CREATE TABLE IF NOT EXISTS "PaymentReceiptDelivery" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "reference" TEXT NOT NULL UNIQUE,
  "kind" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseToken" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "errorCode" TEXT,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "PaymentReceiptDelivery_state_nextAttemptAt_idx" ON "PaymentReceiptDelivery"("state", "nextAttemptAt");
COMMIT;
