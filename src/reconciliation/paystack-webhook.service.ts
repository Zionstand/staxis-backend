import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { Prisma } from 'generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  isRecord,
  SubscriptionEventContext,
} from 'src/paystack/paystack-client';
import { PAYMENT_RECONCILER, PaymentReconciler } from './payment-reconciler';

const SUPPORTED = new Set([
  'charge.success',
  'invoice.update',
  'subscription.create',
  'subscription.disable',
  'subscription.not_renew',
]);
const ACTIVE_STATES = ['PENDING', 'RETRY', 'PROCESSING'];

function field(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 200
    ? value
    : undefined;
}

export function reconciliationErrorCode(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (isRecord(response) && typeof response.code === 'string')
      return response.code.slice(0, 80);
    if (error.getStatus() === 404) return 'PAYMENT_UNBOUND';
  }
  return 'RECONCILIATION_RETRY';
}

@Injectable()
export class PaystackWebhookService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_RECONCILER) private readonly reconciler: PaymentReconciler,
  ) {}

  async accept(rawBody: Buffer | undefined, signature: string | undefined) {
    const secret = process.env.PAYSTACK_SECRET_KEY;
    if (!secret)
      throw new ServiceUnavailableException('Payments are not configured');
    if (!rawBody || !signature || !/^[a-fA-F0-9]{128}$/.test(signature))
      throw new UnauthorizedException('Invalid payment webhook signature');
    const expected = createHmac('sha512', secret).update(rawBody).digest();
    if (!timingSafeEqual(Buffer.from(signature, 'hex'), expected))
      throw new UnauthorizedException('Invalid payment webhook signature');
    let event: unknown;
    try {
      event = JSON.parse(rawBody.toString('utf8')) as unknown;
    } catch {
      throw new BadRequestException('Invalid payment webhook payload');
    }
    if (
      !isRecord(event) ||
      typeof event.event !== 'string' ||
      !isRecord(event.data)
    )
      throw new BadRequestException('Invalid payment webhook payload');
    if (!SUPPORTED.has(event.event)) return { received: true, ignored: true };
    const data = event.data;
    const subscription = isRecord(data.subscription) ? data.subscription : {};
    const transaction = isRecord(data.transaction) ? data.transaction : {};
    const customer = isRecord(data.customer) ? data.customer : {};
    const routing: SubscriptionEventContext = {
      eventType: event.event,
      ...(field(
        event.event === 'charge.success'
          ? data.reference
          : transaction.reference,
      )
        ? {
            reference: field(
              event.event === 'charge.success'
                ? data.reference
                : transaction.reference,
            ),
          }
        : {}),
      ...(field(subscription.subscription_code ?? data.subscription_code)
        ? {
            subscriptionCode: field(
              subscription.subscription_code ?? data.subscription_code,
            ),
          }
        : {}),
      ...(field(customer.customer_code)
        ? { customerCode: field(customer.customer_code) }
        : {}),
      ...(field(data.invoice_code)
        ? { invoiceCode: field(data.invoice_code) }
        : {}),
      ...(field(data.period_start)
        ? { periodStart: field(data.period_start) }
        : {}),
      ...(field(data.period_end) ? { periodEnd: field(data.period_end) } : {}),
    };
    // A failed invoice is a renewal state update, never proof of a charge.
    if (
      event.event === 'invoice.update' &&
      data.paid !== true &&
      transaction.status !== 'success'
    ) {
      return { received: true, ignored: true };
    }
    const actionable =
      event.event === 'charge.success'
        ? !!routing.reference
        : event.event === 'invoice.update'
          ? !!routing.reference && !!routing.subscriptionCode
          : !!routing.subscriptionCode;
    await this.prisma.paystackWebhookInbox.upsert({
      where: { eventKey: createHash('sha256').update(rawBody).digest('hex') },
      update: {},
      create: {
        eventKey: createHash('sha256').update(rawBody).digest('hex'),
        eventType: event.event,
        reference: routing.reference,
        routing: routing as unknown as Prisma.InputJsonValue,
        ...(actionable
          ? {}
          : { state: 'REVIEW', errorCode: 'UNSUPPORTED_EVENT_SHAPE' }),
      },
    });
    return { received: true };
  }

  async processBatch() {
    const now = new Date();
    const rows = await this.prisma.paystackWebhookInbox.findMany({
      where: {
        state: { in: ACTIVE_STATES },
        nextAttemptAt: { lte: now },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
      },
      orderBy: { createdAt: 'asc' },
      take: 5,
    });
    for (const row of rows) {
      const leaseToken = randomUUID();
      const clock = new Date();
      const claimed = await this.prisma.paystackWebhookInbox.updateMany({
        where: {
          id: row.id,
          state: { in: ACTIVE_STATES },
          nextAttemptAt: { lte: clock },
          OR: [{ leaseUntil: null }, { leaseUntil: { lt: clock } }],
        },
        data: {
          state: 'PROCESSING',
          leaseToken,
          leaseUntil: new Date(clock.getTime() + 120_000),
          attempts: { increment: 1 },
        },
      });
      if (claimed.count !== 1) continue;
      try {
        if (!isRecord(row.routing))
          throw new BadRequestException({
            code: 'PAYMENT_MISMATCH',
            message: 'Invalid stored webhook routing',
          });
        const context = row.routing as unknown as SubscriptionEventContext;
        if (
          ['charge.success', 'checkout.reconcile'].includes(row.eventType) &&
          row.reference
        )
          await this.reconciler.reconcile(row.reference);
        else await this.reconciler.processSubscriptionEvent(context);
        await this.prisma.paystackWebhookInbox.updateMany({
          where: { id: row.id, leaseToken },
          data: {
            state: 'PROCESSED',
            processedAt: new Date(),
            leaseToken: null,
            leaseUntil: null,
            errorCode: null,
          },
        });
      } catch (error) {
        const code = reconciliationErrorCode(error);
        // An invoice event may arrive after charge.success and establish a missing binding.
        const terminal =
          ['PAYMENT_MISMATCH', 'PAYMENT_UNBOUND'].includes(code) ||
          row.attempts + 1 >=
            (row.eventType === 'checkout.reconcile' ? 30 : 12);
        await this.prisma.paystackWebhookInbox.updateMany({
          where: { id: row.id, leaseToken },
          data: {
            state: terminal
              ? row.eventType === 'checkout.reconcile' &&
                ['PAYMENT_NOT_SUCCESSFUL', 'PAYMENT_NOT_FOUND'].includes(code)
                ? 'EXPIRED'
                : 'REVIEW'
              : 'RETRY',
            errorCode: code,
            leaseToken: null,
            leaseUntil: null,
            nextAttemptAt: new Date(
              Date.now() +
                Math.min(
                  3_600_000,
                  30_000 * 2 ** Math.min(row.attempts + 1, 7),
                ),
            ),
          },
        });
      }
    }
  }
}
