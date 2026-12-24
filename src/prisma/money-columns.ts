/**
 * The kobo columns are filled by the database and nothing reads them yet. They
 * are left out of every result because BigInt cannot be serialised to JSON.
 * Drop a model from this list when its reads move to kobo.
 */
export const OMIT_UNREAD_MINOR_COLUMNS = {
  company: { amountMinor: true, bundleDiscountMinor: true },
  plan: { priceMinor: true, setupFeeMinor: true },
  bundle: { bundlePriceMinor: true },
  invoice: { subtotalMinor: true, discountMinor: true, totalMinor: true },
  transaction: { amountMinor: true },
  serviceCategory: { hourlyRateMinor: true },
  serviceTask: { fixedPriceMinor: true },
  serviceRequest: { quotedAmountMinor: true },
  serviceRequestItem: { unitPriceMinor: true, lineTotalMinor: true },
  serviceOrder: { totalMinor: true },
  serviceOrderItem: { unitPriceMinor: true, lineTotalMinor: true },
} as const;
