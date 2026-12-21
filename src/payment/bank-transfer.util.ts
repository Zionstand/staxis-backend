/**
 * Pay-by-bank-transfer for subscriptions.
 *
 * A transfer request is an ordinary server-priced subscription checkout
 * (`Transaction` + `checkoutSnapshot`), parked in `AWAITING_TRANSFER` instead
 * of `Pending`. That status is deliberately outside the Paystack recovery
 * scan, so the scheduler never asks Paystack about a reference it has never
 * seen. When staff confirm the money arrived, the same settlement used for
 * card payments runs, with server-built evidence in place of a provider
 * lookup, so plans, invoice, receipt and portal provisioning stay identical.
 */

/** Statuses a card checkout may settle from. */
export const SETTLEABLE_STATUSES = [
  'Pending',
  'Hidden',
  'Resolved',
  'Failed',
  'Replaced',
] as const;

export const AWAITING_TRANSFER = 'AwaitingTransfer';
export const CANCELLED_TRANSFER = 'Cancelled';
/** Closed unpaid after its due date. Staff can still confirm a late transfer. */
export const EXPIRED_TRANSFER = 'Expired';
export const TRANSFER_REFERENCE_PREFIX = 'staxis-transfer-';

/** Days a client has to pay. */
export const TRANSFER_DUE_DAYS = 7;

/** One reminder goes out this many days before the due date. */
export const TRANSFER_REMINDER_DAYS_BEFORE_DUE = 2;

/** Days after the due date before an unpaid invoice closes. */
export const TRANSFER_CLOSE_GRACE_DAYS = 3;

/**
 * How long an open invoice pauses the "you have not paid" emails. Runs a few
 * days past the due date so a transfer staff have yet to confirm isn't chased.
 */
export const TRANSFER_REMINDER_PAUSE_DAYS =
  TRANSFER_DUE_DAYS + TRANSFER_CLOSE_GRACE_DAYS;

export interface BankTransferRecord {
  /** Short code the client puts in the transfer narration, e.g. STX-3F9A2C71. */
  code: string;
  dueAt: string;
  /** The signed checkout, checked again at settlement exactly like a card one. */
  checkout: Record<string, unknown>;
  signature: string;
  remindedAt?: string;
  expiredAt?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  cancelNote?: string;
  confirmedAt?: string;
  confirmedBy?: string;
  confirmNote?: string;
}

export interface BankDetails {
  bankName: string;
  accountName: string;
  accountNumber: string;
}

/**
 * The account clients pay into, from the environment. Returns null when any
 * part is missing, which turns the feature off rather than showing a client
 * half an account number.
 */
export function bankTransferDetails(
  env: NodeJS.ProcessEnv = process.env,
): BankDetails | null {
  const bankName = env.BANK_TRANSFER_BANK_NAME?.trim();
  const accountName = env.BANK_TRANSFER_ACCOUNT_NAME?.trim();
  const accountNumber = env.BANK_TRANSFER_ACCOUNT_NUMBER?.trim();
  if (!bankName || !accountName || !accountNumber) return null;
  return { bankName, accountName, accountNumber };
}

/** STX- plus the first 8 hex digits of the reference's UUID, upper-cased. */
export function transferCode(reference: string): string {
  const uuid = reference.slice(TRANSFER_REFERENCE_PREFIX.length);
  return `STX-${uuid.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}

export function readBankTransfer(value: unknown): BankTransferRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = (value as { bankTransfer?: unknown }).bankTransfer;
  if (!record || typeof record !== 'object' || Array.isArray(record))
    return null;
  const transfer = record as Partial<BankTransferRecord>;
  if (
    typeof transfer.code !== 'string' ||
    typeof transfer.dueAt !== 'string' ||
    typeof transfer.signature !== 'string' ||
    !transfer.checkout ||
    typeof transfer.checkout !== 'object' ||
    Array.isArray(transfer.checkout)
  )
    return null;
  return transfer as BankTransferRecord;
}

/** When an unpaid invoice closes, leaving staff time to match a payment. */
export function transferClosesAt(transfer: { dueAt: string }): Date {
  return new Date(
    Date.parse(transfer.dueAt) +
      TRANSFER_CLOSE_GRACE_DAYS * 24 * 60 * 60 * 1000,
  );
}

/**
 * Subscription receipts only. On-demand work also uses `one_time`, so the
 * description suffix tells the two apart, as settlement does.
 */
export const SUBSCRIPTION_PAYMENT = {
  OR: [
    { type: 'subscription' },
    { type: 'one_time', description: { endsWith: 'Subscription' } },
  ],
};

/** Whole kobo, so ₦1,188,000.00 and 1188000 compare equal and floats can't. */
export const toKobo = (naira: number) => Math.round(naira * 100);
