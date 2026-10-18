import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from 'generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { PaymentService } from 'src/payment/payment.service';
import { OndemandService } from 'src/ondemand/ondemand.service';
import {
  isRecord,
  SubscriptionEventContext,
} from 'src/paystack/paystack-client';
import type { PaymentReconciler } from './payment-reconciler';

@Injectable()
export class PaymentReconciliationService implements PaymentReconciler {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payment: PaymentService,
    private readonly ondemand: OndemandService,
  ) {}

  async queuePendingChecks() {
    // Recover a missed callback/webhook without asking the customer to pay again.
    // Existing durable jobs are excluded so an abandoned old attempt cannot starve newer work.
    const candidates = await this.prisma.$queryRaw<
      { reference: string }[]
    >(Prisma.sql`
      SELECT pending."reference" FROM (
        SELECT t."paystackRef" AS "reference", t."date" AS "createdAt"
        FROM "Transaction" t
        WHERE t."status" IN ('Pending','Hidden','Resolved','Failed','Replaced')
          AND t."paystackRef" IS NOT NULL AND t."checkoutSnapshot"->>'version' = '1'
          AND t."date" >= CURRENT_TIMESTAMP - INTERVAL '3 days'
        UNION
        SELECT a."reference", a."createdAt" FROM "PaymentAttempt" a
        WHERE a."status" IN ('Pending','Failed','Resolved','Replaced')
          AND a."createdAt" >= CURRENT_TIMESTAMP - INTERVAL '3 days'
      ) pending
      WHERE NOT EXISTS (SELECT 1 FROM "PaystackWebhookInbox" i WHERE i."eventKey" = 'checkout:' || pending."reference")
      ORDER BY pending."createdAt" ASC, pending."reference" ASC LIMIT 10
    `);
    for (const candidate of candidates) {
      await this.prisma.paystackWebhookInbox.upsert({
        where: { eventKey: `checkout:${candidate.reference}` },
        update: {},
        create: {
          eventKey: `checkout:${candidate.reference}`,
          eventType: 'checkout.reconcile',
          reference: candidate.reference,
          routing: {
            eventType: 'checkout.reconcile',
            reference: candidate.reference,
          },
          nextAttemptAt: new Date(Date.now() + 60_000),
        },
      });
    }
  }

  async reconcile(reference: string) {
    const attempt = await this.prisma.paymentAttempt.findUnique({
      where: { reference },
      select: { id: true },
    });
    if (attempt) return this.ondemand.reconcilePayment(reference);
    // An administrator may retry a renewal only with a previously authenticated invoice association.
    const invoice = await this.prisma.paystackWebhookInbox.findFirst({
      where: { reference, eventType: 'invoice.update' },
      orderBy: { createdAt: 'desc' },
    });
    if (invoice && isRecord(invoice.routing))
      return this.processSubscriptionEvent(
        invoice.routing as unknown as SubscriptionEventContext,
      );
    const saved = await this.prisma.transaction.findUnique({
      where: { paystackRef: reference },
      select: { id: true },
    });
    if (!saved)
      throw new BadRequestException({
        code: 'PAYMENT_UNBOUND',
        message: 'No server-created purchase is bound to this reference',
      });
    return this.payment.reconcileReference(reference);
  }

  async processSubscriptionEvent(event: SubscriptionEventContext) {
    const result = await this.payment.reconcileSubscriptionEvent(event);
    if (event.reference) {
      await this.prisma.paystackWebhookInbox.updateMany({
        where: {
          reference: event.reference,
          state: 'REVIEW',
          errorCode: 'PAYMENT_UNBOUND',
        },
        data: { state: 'PROCESSED', processedAt: new Date(), errorCode: null },
      });
    }
    return result;
  }
}
