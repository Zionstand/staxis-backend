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
