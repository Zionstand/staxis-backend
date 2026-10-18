import type { SubscriptionEventContext } from 'src/paystack/paystack-client';

export const PAYMENT_RECONCILER = Symbol('PAYMENT_RECONCILER');
export interface PaymentReconciler {
  reconcile(
    reference: string,
    event?: SubscriptionEventContext,
  ): Promise<unknown>;
  processSubscriptionEvent(event: SubscriptionEventContext): Promise<unknown>;
}
