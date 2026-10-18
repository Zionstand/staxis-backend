export interface CheckoutLineItem {
  planId: string;
  name: string;
  trackTitle: string;
  monthlyAmount: number;
  periodAmount: number;
}

export interface SettlementReview {
  requiresReview: true;
  reviewReason:
    'OLDER_CHECKOUT_AFTER_NEWER_PAYMENT' | 'CHECKOUT_OWNER_COMPANY_CHANGED';
  reviewedAgainstReference: string;
  reviewDetectedAt: string;
}

export const REVIEW_PAYMENT_MESSAGE =
  'Payment received and saved for review. Your newer subscription is unchanged.';

export interface CheckoutSnapshot extends Partial<SettlementReview> {
  version: 1;
  ownerUserId: string;
  createdAt: string;
  authorizationUrl: string;
  reference: string;
  amount: number;
  discountAmount: number;
  subtotal: number;
  bundleDiscount: number;
  cycleDiscount: number;
  lineItems: CheckoutLineItem[];
  billingCycle: 'monthly' | 'quarterly' | 'annually';
  selectedPlans: string[];
  mode: 'replace' | 'merge';
  bundleId?: string;
  autoRenew?: boolean;
  payerEmail?: string;
  callbackUrl?: string;
  hiddenAt?: string;
  hiddenBy?: string;
  replacement?: {
    byReference: string;
    at: string;
  };
  resolution?: {
    reason: 'CUSTOMER_DECLINED' | 'CUSTOMER_MISTAKE' | 'FAILED';
    note: string;
    at: string;
    actor: { id: string; firstName: string; lastName: string };
  };
}

export function readSettlementReview(value: unknown): SettlementReview | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const review = value as Partial<SettlementReview>;
  if (
    review.requiresReview !== true ||
    ![
      'OLDER_CHECKOUT_AFTER_NEWER_PAYMENT',
      'CHECKOUT_OWNER_COMPANY_CHANGED',
    ].includes(review.reviewReason ?? '') ||
    typeof review.reviewedAgainstReference !== 'string' ||
    typeof review.reviewDetectedAt !== 'string'
  ) {
    return null;
  }
  return {
    requiresReview: true,
    reviewReason: review.reviewReason as SettlementReview['reviewReason'],
    reviewedAgainstReference: review.reviewedAgainstReference,
    reviewDetectedAt: review.reviewDetectedAt,
  };
}

export function readCheckoutSnapshot(value: unknown): CheckoutSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const snapshot = value as Partial<CheckoutSnapshot>;
  if (
    snapshot.version !== 1 ||
    typeof snapshot.ownerUserId !== 'string' ||
    typeof snapshot.reference !== 'string' ||
    typeof snapshot.authorizationUrl !== 'string' ||
    !Number.isFinite(snapshot.amount) ||
    (snapshot.amount ?? 0) <= 0 ||
    !Array.isArray(snapshot.selectedPlans) ||
    !snapshot.selectedPlans.length ||
    !snapshot.selectedPlans.every((id) => typeof id === 'string') ||
    !Array.isArray(snapshot.lineItems) ||
    snapshot.lineItems.length !== snapshot.selectedPlans.length ||
    !snapshot.lineItems.every(
      (item) =>
        item &&
        typeof item.planId === 'string' &&
        typeof item.name === 'string' &&
        Number.isFinite(item.monthlyAmount) &&
        item.monthlyAmount > 0 &&
        Number.isFinite(item.periodAmount) &&
        item.periodAmount > 0,
    ) ||
    !['monthly', 'quarterly', 'annually'].includes(
      snapshot.billingCycle ?? '',
    ) ||
    !['replace', 'merge'].includes(snapshot.mode ?? '') ||
    (snapshot.autoRenew !== undefined &&
      typeof snapshot.autoRenew !== 'boolean') ||
    (snapshot.bundleId !== undefined &&
      typeof snapshot.bundleId !== 'string') ||
    (snapshot.payerEmail !== undefined &&
      typeof snapshot.payerEmail !== 'string') ||
    (snapshot.replacement !== undefined &&
      (!snapshot.replacement ||
        typeof snapshot.replacement.byReference !== 'string' ||
        typeof snapshot.replacement.at !== 'string'))
  ) {
    return null;
  }
  return snapshot as CheckoutSnapshot;
}

/** True only when two snapshots describe the same server-priced purchase. */
export function sameCheckoutPurchase(
  left: CheckoutSnapshot,
  right: CheckoutSnapshot,
): boolean {
  const samePlans = (a: string[], b: string[]) => {
    if (a.length !== b.length) return false;
    const sortedA = [...a].sort();
    const sortedB = [...b].sort();
    return sortedA.every((planId, index) => planId === sortedB[index]);
  };
  const sameLinePricing = (a: CheckoutSnapshot, b: CheckoutSnapshot) => {
    const pricing = (snapshot: CheckoutSnapshot) =>
      snapshot.lineItems
        .map((item) => [item.planId, item.monthlyAmount, item.periodAmount])
        .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
    return JSON.stringify(pricing(a)) === JSON.stringify(pricing(b));
  };

  return (
    left.ownerUserId === right.ownerUserId &&
    typeof left.payerEmail === 'string' &&
    left.payerEmail === right.payerEmail &&
    samePlans(left.selectedPlans, right.selectedPlans) &&
    left.billingCycle === right.billingCycle &&
    left.mode === right.mode &&
    left.bundleId === right.bundleId &&
    left.autoRenew === right.autoRenew &&
    left.amount === right.amount &&
    left.discountAmount === right.discountAmount &&
    left.subtotal === right.subtotal &&
    left.bundleDiscount === right.bundleDiscount &&
    left.cycleDiscount === right.cycleDiscount &&
    sameLinePricing(left, right)
  );
}

export const transactionSelect = {
  id: true,
  amount: true,
  description: true,
  status: true,
  date: true,
  paystackRef: true,
  type: true,
  companyId: true,
  checkoutSnapshot: true,
} as const;

interface TransactionProjectionInput {
  id: string;
  amount: number;
  description: string;
  status: string;
  date: Date;
  paystackRef: string | null;
  type: string;
  companyId: string;
  checkoutSnapshot?: unknown;
}

/** Explicit projection keeps private checkout URLs out of company/admin feeds. */
export function publicTransaction(
  transaction: TransactionProjectionInput,
  viewerUserId?: string,
) {
  const snapshot = readCheckoutSnapshot(transaction.checkoutSnapshot);
  const review = readSettlementReview(transaction.checkoutSnapshot);
  return {
    id: transaction.id,
    amount: transaction.amount,
    description: transaction.description,
    status: transaction.status,
    date: transaction.date,
    paystackRef: transaction.paystackRef,
    type: transaction.type,
    companyId: transaction.companyId,
    requiresReview: !!review,
    ...(review && viewerUserId === undefined
      ? {
          reviewReason: review.reviewReason,
          reviewedAgainstReference: review.reviewedAgainstReference,
          reviewDetectedAt: review.reviewDetectedAt,
        }
      : {}),
    canResume:
      transaction.status === 'Pending' &&
      !!snapshot &&
      snapshot.ownerUserId === viewerUserId,
    ...(snapshot?.resolution
      ? {
          resolutionReason: snapshot.resolution.reason,
          ...(viewerUserId === undefined
            ? {
                resolutionNote: snapshot.resolution.note,
                resolvedAt: snapshot.resolution.at,
                resolvedBy: snapshot.resolution.actor,
              }
            : {}),
        }
      : {}),
  };
}
