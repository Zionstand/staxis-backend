import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

export interface PaystackTransaction {
  id?: number | string;
  status: string;
  reference: string;
  amount: number;
  currency: string;
  created_at?: string;
  paid_at?: string;
  customer?: { email?: string; customer_code?: string };
  authorization?: { authorization_code?: string; signature?: string };
  subscription?: { subscription_code?: string };
  plan?: unknown;
  plan_object?: unknown;
  metadata?: unknown;
}

export interface SubscriptionEventContext {
  eventType: string;
  reference?: string;
  subscriptionCode?: string;
  customerCode?: string;
  invoiceCode?: string;
  periodStart?: string;
  periodEnd?: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function assertCheckoutUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException('Invalid payment checkout URL');
  }
  if (
    url.origin !== 'https://checkout.paystack.com' ||
    url.username ||
    url.password
  ) {
    throw new BadRequestException('Invalid payment checkout URL');
  }
  return url.toString();
}

/** Fixed origin and deadline; upstream diagnostics and credentials never reach clients. */
export async function paystackRequest<T = Record<string, unknown>>(
  endpoint: string,
  init: RequestInit = {},
): Promise<T> {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret)
    throw new ServiceUnavailableException('Payments are not configured');
  if (!endpoint.startsWith('/') || endpoint.startsWith('//')) {
    throw new Error(
      'Paystack endpoint must be relative to the fixed API origin',
    );
  }
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`https://api.paystack.co${endpoint}`, {
      ...init,
      headers: {
        ...init.headers,
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
    });
    const body: unknown = await response.json();
    if (response.status === 404) {
      throw new BadRequestException({
        code: 'PAYMENT_NOT_FOUND',
        message: 'Payment is not available from the provider',
      });
    }
    if (!response.ok || !isRecord(body) || body.status !== true) {
      throw new ServiceUnavailableException(
        'Payment provider is temporarily unavailable',
      );
    }
    return body.data as T;
  } catch (error) {
    if (
      error instanceof BadRequestException ||
      error instanceof ServiceUnavailableException
    )
      throw error;
    throw new ServiceUnavailableException(
      'Payment provider is temporarily unavailable',
    );
  } finally {
    clearTimeout(deadline);
  }
}

export async function initializePaystack(payload: {
  email: string;
  amount: number;
  currency: 'NGN';
  reference: string;
  callback_url?: string;
  metadata?: string | Record<string, unknown>;
  plan?: string;
}) {
  if (
    !Number.isSafeInteger(payload.amount) ||
    payload.amount <= 0 ||
    !/^[A-Za-z0-9.=-]{1,200}$/.test(payload.reference)
  ) {
    throw new BadRequestException('Invalid payment amount or reference');
  }
  const data = await paystackRequest<unknown>('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({
      ...payload,
      ...(isRecord(payload.metadata)
        ? { metadata: JSON.stringify(payload.metadata) }
        : {}),
    }),
  });
  if (
    !isRecord(data) ||
    data.reference !== payload.reference ||
    typeof data.authorization_url !== 'string'
  ) {
    throw new ServiceUnavailableException('Unable to initialize payment');
  }
  return {
    reference: payload.reference,
    authorizationUrl: assertCheckoutUrl(data.authorization_url),
  };
}

/** Does not turn pending/failed into success. The bound purchase decides settlement. */
export async function verifyPaystack(
  reference: string,
): Promise<PaystackTransaction> {
  if (!reference || reference.length > 200)
    throw new BadRequestException('Invalid payment reference');
  const data = await paystackRequest<unknown>(
    `/transaction/verify/${encodeURIComponent(reference)}`,
  );
  if (
    !isRecord(data) ||
    typeof data.status !== 'string' ||
    typeof data.reference !== 'string' ||
    typeof data.amount !== 'number' ||
    typeof data.currency !== 'string'
  ) {
    throw new ServiceUnavailableException('Invalid payment provider response');
  }
  const transaction = data as unknown as PaystackTransaction;
  // When the account passes Paystack's fee to the payer, `amount` is price plus fee and
  // `requested_amount` is the price we asked for. Everything downstream compares and records
  // the price. A charge below what was asked keeps `amount`, so it still fails to match.
  const requested = data.requested_amount;
  if (
    typeof requested === 'number' &&
    Number.isSafeInteger(requested) &&
    requested > 0 &&
    transaction.amount >= requested
  ) {
    return { ...transaction, amount: requested };
  }
  return transaction;
}
