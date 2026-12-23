export type SubscriptionReceiptPayload = {
  companyId: string;
  companyName: string;
  companyAddress: string | null;
  companyEmail: string;
  firstName: string;
  planNames: string[];
  planPrices: { name: string; price: number }[];
  subtotal: number;
  discount: number;
  total: number;
  billingCycle: string;
  paystackRef: string;
  paidAt: string;
  invoiceNumber: number;
  nextBilling: string | null;
  requiresReview: boolean;
};
