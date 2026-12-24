-- P3-03 stage 1: kobo (BigInt) columns beside every Float naira column.
-- A trigger fills them on every write, so there is no window in which a row can
-- be missing its kobo value, including while the previous release is still
-- serving during a deploy.
BEGIN;

-- Fail the deploy rather than queue live queries behind a lock.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "Company" ADD COLUMN "amountMinor" BIGINT, ADD COLUMN "bundleDiscountMinor" BIGINT;

CREATE FUNCTION sync_company_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."amountMinor" := round(NEW."amount"::numeric * 100)::bigint;
  NEW."bundleDiscountMinor" := round(NEW."bundleDiscount"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_company_minor BEFORE INSERT OR UPDATE ON "Company"
  FOR EACH ROW EXECUTE FUNCTION sync_company_minor();

UPDATE "Company" SET "amountMinor" = round("amount"::numeric * 100)::bigint, "bundleDiscountMinor" = round("bundleDiscount"::numeric * 100)::bigint;

ALTER TABLE "Plan" ADD COLUMN "priceMinor" BIGINT, ADD COLUMN "setupFeeMinor" BIGINT;

CREATE FUNCTION sync_plan_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."priceMinor" := round(NEW."price"::numeric * 100)::bigint;
  NEW."setupFeeMinor" := round(NEW."setupFee"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_plan_minor BEFORE INSERT OR UPDATE ON "Plan"
  FOR EACH ROW EXECUTE FUNCTION sync_plan_minor();

UPDATE "Plan" SET "priceMinor" = round("price"::numeric * 100)::bigint, "setupFeeMinor" = round("setupFee"::numeric * 100)::bigint;

ALTER TABLE "Bundle" ADD COLUMN "bundlePriceMinor" BIGINT;

CREATE FUNCTION sync_bundle_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."bundlePriceMinor" := round(NEW."bundlePrice"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_bundle_minor BEFORE INSERT OR UPDATE ON "Bundle"
  FOR EACH ROW EXECUTE FUNCTION sync_bundle_minor();

UPDATE "Bundle" SET "bundlePriceMinor" = round("bundlePrice"::numeric * 100)::bigint;

ALTER TABLE "Invoice" ADD COLUMN "subtotalMinor" BIGINT, ADD COLUMN "discountMinor" BIGINT, ADD COLUMN "totalMinor" BIGINT;

CREATE FUNCTION sync_invoice_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."subtotalMinor" := round(NEW."subtotal"::numeric * 100)::bigint;
  NEW."discountMinor" := round(NEW."discount"::numeric * 100)::bigint;
  NEW."totalMinor" := round(NEW."total"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_invoice_minor BEFORE INSERT OR UPDATE ON "Invoice"
  FOR EACH ROW EXECUTE FUNCTION sync_invoice_minor();

UPDATE "Invoice" SET "subtotalMinor" = round("subtotal"::numeric * 100)::bigint, "discountMinor" = round("discount"::numeric * 100)::bigint, "totalMinor" = round("total"::numeric * 100)::bigint;

ALTER TABLE "Transaction" ADD COLUMN "amountMinor" BIGINT;

CREATE FUNCTION sync_transaction_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."amountMinor" := round(NEW."amount"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_transaction_minor BEFORE INSERT OR UPDATE ON "Transaction"
  FOR EACH ROW EXECUTE FUNCTION sync_transaction_minor();

UPDATE "Transaction" SET "amountMinor" = round("amount"::numeric * 100)::bigint;

ALTER TABLE "ServiceCategory" ADD COLUMN "hourlyRateMinor" BIGINT;

CREATE FUNCTION sync_servicecategory_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."hourlyRateMinor" := round(NEW."hourlyRate"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_servicecategory_minor BEFORE INSERT OR UPDATE ON "ServiceCategory"
  FOR EACH ROW EXECUTE FUNCTION sync_servicecategory_minor();

UPDATE "ServiceCategory" SET "hourlyRateMinor" = round("hourlyRate"::numeric * 100)::bigint;

ALTER TABLE "ServiceTask" ADD COLUMN "fixedPriceMinor" BIGINT;

CREATE FUNCTION sync_servicetask_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."fixedPriceMinor" := round(NEW."fixedPrice"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_servicetask_minor BEFORE INSERT OR UPDATE ON "ServiceTask"
  FOR EACH ROW EXECUTE FUNCTION sync_servicetask_minor();

UPDATE "ServiceTask" SET "fixedPriceMinor" = round("fixedPrice"::numeric * 100)::bigint;

ALTER TABLE "ServiceRequest" ADD COLUMN "quotedAmountMinor" BIGINT;

CREATE FUNCTION sync_servicerequest_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."quotedAmountMinor" := round(NEW."quotedAmount"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_servicerequest_minor BEFORE INSERT OR UPDATE ON "ServiceRequest"
  FOR EACH ROW EXECUTE FUNCTION sync_servicerequest_minor();

UPDATE "ServiceRequest" SET "quotedAmountMinor" = round("quotedAmount"::numeric * 100)::bigint;

ALTER TABLE "ServiceRequestItem" ADD COLUMN "unitPriceMinor" BIGINT, ADD COLUMN "lineTotalMinor" BIGINT;

CREATE FUNCTION sync_servicerequestitem_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."unitPriceMinor" := round(NEW."unitPrice"::numeric * 100)::bigint;
  NEW."lineTotalMinor" := round(NEW."lineTotal"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_servicerequestitem_minor BEFORE INSERT OR UPDATE ON "ServiceRequestItem"
  FOR EACH ROW EXECUTE FUNCTION sync_servicerequestitem_minor();

UPDATE "ServiceRequestItem" SET "unitPriceMinor" = round("unitPrice"::numeric * 100)::bigint, "lineTotalMinor" = round("lineTotal"::numeric * 100)::bigint;

ALTER TABLE "ServiceOrder" ADD COLUMN "totalMinor" BIGINT;

CREATE FUNCTION sync_serviceorder_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."totalMinor" := round(NEW."total"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_serviceorder_minor BEFORE INSERT OR UPDATE ON "ServiceOrder"
  FOR EACH ROW EXECUTE FUNCTION sync_serviceorder_minor();

UPDATE "ServiceOrder" SET "totalMinor" = round("total"::numeric * 100)::bigint;

ALTER TABLE "ServiceOrderItem" ADD COLUMN "unitPriceMinor" BIGINT, ADD COLUMN "lineTotalMinor" BIGINT;

CREATE FUNCTION sync_serviceorderitem_minor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."unitPriceMinor" := round(NEW."unitPrice"::numeric * 100)::bigint;
  NEW."lineTotalMinor" := round(NEW."lineTotal"::numeric * 100)::bigint;
  RETURN NEW;
END $$;

CREATE TRIGGER sync_serviceorderitem_minor BEFORE INSERT OR UPDATE ON "ServiceOrderItem"
  FOR EACH ROW EXECUTE FUNCTION sync_serviceorderitem_minor();

UPDATE "ServiceOrderItem" SET "unitPriceMinor" = round("unitPrice"::numeric * 100)::bigint, "lineTotalMinor" = round("lineTotal"::numeric * 100)::bigint;

COMMIT;
