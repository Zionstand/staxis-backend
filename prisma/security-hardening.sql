-- Review against the deployed schema and back up before running.
-- Additive security changes only; this does not apply other pending features.
BEGIN;
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "sessionVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "resetOTPAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "resetOTPRequestCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "resetOTPWindowStart" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "resetOTPSentAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "AuthRateLimit" (
  "key" TEXT NOT NULL PRIMARY KEY,
  "count" INTEGER NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "AuthRateLimit_expiresAt_idx" ON "AuthRateLimit"("expiresAt");
COMMIT;
