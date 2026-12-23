import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { InvoiceService } from 'src/invoice/invoice.service';
import { PaymentConfirmationEmail } from 'emails/payment-confirmation-email';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NOTIFICATION_EVENTS } from 'src/notification/events/notification.events';
import {
  NotificationType,
  RecipientType,
} from 'src/notification/enums/notification-type.enum';
import { Prisma, Transaction } from 'generated/prisma/client';
import { isRecord } from 'src/paystack/paystack-client';
import { processReceiptDeliveries } from 'src/paystack/receipt-delivery';
import type { PaymentReceiptDelivery } from 'generated/prisma/client';
import {
  CheckoutSnapshot,
  readSettlementReview,
  REVIEW_PAYMENT_MESSAGE,
  SettlementReview,
} from 'src/payment/payment-snapshot.util';

import { SubscriptionReceiptPayload } from 'src/payment/payment-receipt.types';

/** Invoices and receipts for money already recorded. */
@Injectable()
export class PaymentReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
    private readonly invoiceService: InvoiceService,
    private readonly mail: MailService,
  ) {}

  async retryReceiptDeliveries(): Promise<void> {
    await processReceiptDeliveries(this.prisma, ['subscription'], (job) =>
      this.deliverSubscriptionReceipt(job),
    );
  }

  async repairPaidInvoice(
    transaction: Transaction,
    snapshot: CheckoutSnapshot,
  ) {
    const reference = transaction.paystackRef;
    if (!reference)
      throw new BadRequestException('Paid subscription has no reference');
    const [user, company, plans] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: snapshot.ownerUserId } }),
      this.prisma.company.findUnique({ where: { id: transaction.companyId } }),
      Promise.resolve(
        snapshot.lineItems.map((item) => ({
          name: item.name,
          price: item.monthlyAmount,
        })),
      ),
    ]);
    if (!user || !company)
      throw new ServiceUnavailableException('Payment repair is pending');
    const review = readSettlementReview(transaction.checkoutSnapshot);
    const cycle = snapshot.billingCycle;
    const discount = snapshot.discountAmount ?? 0;
    const subtotal = snapshot.subtotal ?? transaction.amount + discount;
    const paidAt = transaction.date ?? new Date();
    await this.prisma.$transaction(async (database) => {
      await database.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${transaction.companyId} FOR UPDATE`;
      const current = await database.invoice.findUnique({
        where: { paystackRef: reference },
      });
      const invoice =
        current ??
        (await database.invoice.create({
          data: {
            companyId: transaction.companyId,
            planNames: plans.map((plan) => plan.name),
            subtotal,
            discount,
            total: transaction.amount,
            billingCycle: cycle,
            paystackRef: reference,
            paidAt,
            nextBilling: review ? null : company.nextBilling,
          },
        }));
      const payload: SubscriptionReceiptPayload = {
        companyId: transaction.companyId,
        companyName: company.name,
        companyAddress: company.address ?? null,
        companyEmail: snapshot.payerEmail ?? user.email,
        firstName: user.firstName,
        planNames: plans.map((plan) => plan.name),
        planPrices: plans,
        subtotal,
        discount,
        total: transaction.amount,
        billingCycle: cycle,
        paystackRef: reference,
        paidAt: paidAt.toISOString(),
        invoiceNumber: invoice.invoiceNumber,
        nextBilling:
          review || !company.nextBilling
            ? null
            : company.nextBilling.toISOString(),
        requiresReview: !!review,
      };
      await database.paymentReceiptDelivery.upsert({
        where: { reference },
        create: {
          reference,
          kind: 'subscription',
          payload: payload,
        },
        update: {},
      });
    });
  }

  async recordTransferredOwnerPayment(
    transaction: Transaction,
    snapshot: CheckoutSnapshot,
    payer: { email: string; firstName: string },
  ) {
    const reference = transaction.paystackRef;
    if (!reference)
      throw new BadRequestException('Paid subscription has no reference');
    const review: SettlementReview = {
      requiresReview: true,
      reviewReason: 'CHECKOUT_OWNER_COMPANY_CHANGED',
      reviewedAgainstReference: 'owner-company-changed',
      reviewDetectedAt: new Date().toISOString(),
    };
    const paidAt = new Date();
    const planNames = snapshot.lineItems.map((item) => item.name);
    const planPrices = snapshot.lineItems.map((item) => ({
      name: item.name,
      price: item.monthlyAmount,
    }));
    let invoiceNumber = 0;
    await this.prisma.$transaction(async (database) => {
      const settled = await database.transaction.updateMany({
        where: {
          id: transaction.id,
          companyId: transaction.companyId,
          status: {
            in: ['Pending', 'Hidden', 'Resolved', 'Failed', 'Replaced'],
          },
        },
        data: {
          status: 'Paid',
          date: paidAt,
          checkoutSnapshot: {
            ...snapshot,
            ...review,
          } as unknown as Prisma.InputJsonValue,
        },
      });
      if (settled.count !== 1)
        throw new ConflictException('Payment is already being recorded');
      const company = await database.company.findUnique({
        where: { id: transaction.companyId },
      });
      const invoice =
        (await database.invoice.findUnique({
          where: { paystackRef: reference },
        })) ??
        (await database.invoice.create({
          data: {
            companyId: transaction.companyId,
            planNames,
            subtotal: snapshot.subtotal,
            discount: snapshot.discountAmount,
            total: snapshot.amount,
            billingCycle: snapshot.billingCycle,
            paystackRef: reference,
            paidAt,
            nextBilling: null,
          },
        }));
      invoiceNumber = invoice.invoiceNumber;
      const payload: SubscriptionReceiptPayload = {
        companyId: transaction.companyId,
        companyName: company?.name ?? 'Staxis Customer',
        companyAddress: company?.address ?? null,
        companyEmail: payer.email,
        firstName: payer.firstName,
        planNames,
        planPrices,
        subtotal: snapshot.subtotal,
        discount: snapshot.discountAmount,
        total: snapshot.amount,
        billingCycle: snapshot.billingCycle,
        paystackRef: reference,
        paidAt: paidAt.toISOString(),
        invoiceNumber,
        nextBilling: null,
        requiresReview: true,
      };
      await database.paymentReceiptDelivery.upsert({
        where: { reference },
        create: {
          reference,
          kind: 'subscription',
          payload,
        },
        update: {},
      });
    });
    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.PAYMENT_SUCCESSFUL,
      title: 'Payment Received for Review',
      message: REVIEW_PAYMENT_MESSAGE,
      companyId: transaction.companyId,
      recipientType: RecipientType.USER,
      metadata: { reference, amount: snapshot.amount, requiresReview: true },
    });
    return {
      message: REVIEW_PAYMENT_MESSAGE,
      alreadyProcessed: false,
      requiresReview: true,
      invoiceNumber,
    };
  }

  async deliverSubscriptionReceipt(job: PaymentReceiptDelivery) {
    if (!isRecord(job.payload)) throw new Error('invalid-receipt-payload');
    const payload = job.payload as unknown as SubscriptionReceiptPayload;
    const pdf = await this.invoiceService.generatePdfBase64({
      invoiceNumber: payload.invoiceNumber,
      companyName: payload.companyName,
      companyAddress: payload.companyAddress,
      companyEmail: payload.companyEmail,
      planNames: payload.planNames,
      planPrices: payload.planPrices,
      subtotal: payload.subtotal,
      discount: payload.discount,
      total: payload.total,
      billingCycle: payload.billingCycle,
      paystackRef: payload.paystackRef,
      paidAt: new Date(payload.paidAt),
      nextBilling: payload.nextBilling ? new Date(payload.nextBilling) : null,
      requiresReview: payload.requiresReview,
    });
    const delivered = await this.mail.sendMail({
      toEmail: payload.companyEmail,
      toName: payload.firstName,
      subject: payload.requiresReview
        ? 'Payment Received | Review Required'
        : 'Your Staxis Subscription is Active | Payment Confirmed',
      html: PaymentConfirmationEmail({
        firstName: payload.firstName,
        companyName: payload.companyName,
        planNames: payload.planNames,
        amount: payload.total,
        billingCycle: payload.billingCycle,
        nextBilling:
          payload.requiresReview || !payload.nextBilling
            ? null
            : new Date(payload.nextBilling),
        requiresReview: payload.requiresReview,
        reference: payload.paystackRef,
      }),
      ...(pdf
        ? {
            attachment: {
              filename: `Invoice-INV-${String(payload.invoiceNumber).padStart(6, '0')}.pdf`,
              base64Content: pdf,
            },
          }
        : {}),
    });
    if (!delivered) throw new Error('receipt-email-failed');
  }
}
