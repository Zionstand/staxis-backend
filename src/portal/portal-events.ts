// Emitted after a payment that turned a company's paymentVerified from false to true has
// committed. The portal uses it to create the company's portal client (PortalNotifyService).
export const PORTAL_EVENTS = {
  COMPANY_PAID: 'portal.company-paid',
} as const;

export interface CompanyPaidEvent {
  companyId: string;
}
