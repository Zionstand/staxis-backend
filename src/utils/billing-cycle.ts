/**
 * Subscription billing cycles and their prepayment discounts.
 *
 * Paying up front buys a discount: nothing monthly, 5% quarterly, 10% annually.
 * These rates are mirrored in the frontend (`lib/billing-cycle.ts`) because the
 * customer must see the same figure they are charged — if the two ever
 * disagree, the server's number is the one that is billed.
 */

export type BillingCycle = 'monthly' | 'quarterly' | 'annually';

/** Months of service bought in one payment. */
export const BILLING_MULTIPLIERS: Record<string, number> = {
  monthly: 1,
  quarterly: 3,
  annually: 12,
};

export const BILLING_DISCOUNTS: Record<string, number> = {
  monthly: 0,
  quarterly: 0.05,
  annually: 0.1,
};

/**
 * Price a set of monthly plan prices for one billing period.
 *
 * `monthlySubtotal` is the combined per-month price. The discount is rounded to
 * whole naira so the charged amount never carries fractional kobo.
 */
export function computePeriodAmount(monthlySubtotal: number, cycle: string) {
  const multiplier = BILLING_MULTIPLIERS[cycle] ?? 1;
  const discountRate = BILLING_DISCOUNTS[cycle] ?? 0;

  const periodSubtotal = monthlySubtotal * multiplier;
  const discountAmount = Math.round(periodSubtotal * discountRate);

  return {
    periodSubtotal,
    discountAmount,
    finalAmount: periodSubtotal - discountAmount,
  };
}

/** When a period of this cycle that begins at `from` ends. */
export function addBillingPeriod(from: Date, cycle: string): Date {
  const end = new Date(from);
  if (cycle === 'quarterly') end.setDate(end.getDate() + 90);
  else if (cycle === 'annually') end.setFullYear(end.getFullYear() + 1);
  else end.setDate(end.getDate() + 30);
  return end;
}

/**
 * When a newly paid period starts.
 *
 * Renewing early must not cost the customer days they already paid for, so a
 * renewal of the same plans starts when the current period ends. Any other
 * purchase starts now: days bought at one price must not turn into days on a
 * different set of plans. `purchasedPlans` is what this payment bought, not the
 * merged set, so paying for one plan cannot extend the others.
 */
export function renewalStart(
  company: {
    paymentVerified: boolean;
    status: string;
    nextBilling: Date | null;
    selectedPlans: string[];
  },
  purchasedPlans: string[],
  now: Date,
): Date {
  const purchased = new Set(purchasedPlans);
  const current = new Set(company.selectedPlans);
  const samePlans =
    purchased.size === current.size &&
    [...purchased].every((id) => current.has(id));
  return company.paymentVerified &&
    company.status !== 'CANCELLED' &&
    company.nextBilling &&
    company.nextBilling.getTime() > now.getTime() &&
    samePlans
    ? company.nextBilling
    : now;
}

/**
 * First day covered by a paid period, for documents. An early renewal is paid
 * for before its period begins, so the payment date alone would overstate it.
 */
export function servicePeriodStart(
  paidAt: Date,
  periodEnd: Date | null,
  cycle: string,
): Date {
  if (!periodEnd || !(cycle in BILLING_MULTIPLIERS)) return paidAt;
  const start = new Date(periodEnd);
  if (cycle === 'quarterly') start.setDate(start.getDate() - 90);
  else if (cycle === 'annually') start.setFullYear(start.getFullYear() - 1);
  else start.setDate(start.getDate() - 30);
  return start.getTime() > paidAt.getTime() ? start : paidAt;
}
