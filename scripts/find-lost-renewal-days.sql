-- Read-only. Lists clients who renewed early before 21 Dec 2026 and lost days
-- they had already paid for. Changes nothing; run it in the Neon SQL editor.
-- One row per renewal that lost at least a day. Each invoice stores the
-- paid-until date it set, so a loss is: (old end date + period bought) - new end.
WITH paid AS (
  SELECT i."companyId", i."invoiceNumber", i."paidAt", i."nextBilling",
         i."billingCycle", i.total,
         ARRAY(SELECT DISTINCT p FROM unnest(i."planNames") p ORDER BY p) AS plans,
         COALESCE(t."checkoutSnapshot"->>'mode', 'replace') AS mode
  FROM "Invoice" i
  LEFT JOIN "Transaction" t ON t."paystackRef" = i."paystackRef"
  WHERE i.kind = 'subscription' AND i.status = 'PAID'
    AND i."nextBilling" IS NOT NULL
    AND COALESCE(t.status, 'Paid') = 'Paid'
), steps AS (
  SELECT *,
    LAG("nextBilling") OVER w AS old_end,
    LAG(plans) OVER w AS old_plans,
    LAG(mode) OVER w AS old_mode,
    LAST_VALUE("nextBilling") OVER (w ROWS BETWEEN UNBOUNDED PRECEDING
                                    AND UNBOUNDED FOLLOWING) AS last_end
  FROM paid
  WINDOW w AS (PARTITION BY "companyId" ORDER BY "paidAt", "invoiceNumber")
), losses AS (
  SELECT *,
    ROUND(EXTRACT(EPOCH FROM old_end + CASE "billingCycle"
        WHEN 'quarterly' THEN INTERVAL '90 days'
        WHEN 'annually' THEN INTERVAL '1 year'
        ELSE INTERVAL '30 days' END - "nextBilling") / 86400)::int AS days_lost,
    CASE
      WHEN mode = 'merge' OR old_mode = 'merge' THEN 'CHECK BY HAND: plan was added'
      WHEN plans = old_plans THEN 'OWED'
      ELSE 'NOT OWED: plans changed'
    END AS verdict
  FROM steps
  WHERE old_end > "paidAt" + INTERVAL '1 day'
)
SELECT c.name AS client, l.verdict, l.days_lost,
  l."invoiceNumber" AS invoice, l."paidAt"::date AS paid_on,
  l.old_end::date AS was_paid_until, l."nextBilling"::date AS became,
  array_to_string(l.old_plans, ' + ') AS old_plans,
  array_to_string(l.plans, ' + ') AS new_plans, l."billingCycle" AS cycle,
  c.status AS status_now, c."nextBilling"::date AS paid_until_now,
  SUM(l.days_lost) FILTER (WHERE l.verdict = 'OWED') OVER co AS total_owed,
  (c."nextBilling" + SUM(l.days_lost) FILTER (WHERE l.verdict = 'OWED') OVER co
    * INTERVAL '1 day')::date AS corrected_date,
  CASE WHEN c."nextBilling"::date IS DISTINCT FROM l.last_end::date
    THEN 'Date differs from last invoice: check first' ELSE '' END AS warning
FROM losses l JOIN "Company" c ON c.id = l."companyId"
WHERE l.days_lost >= 1
WINDOW co AS (PARTITION BY l."companyId")
ORDER BY l.verdict = 'OWED' DESC, c.name, l."paidAt";
