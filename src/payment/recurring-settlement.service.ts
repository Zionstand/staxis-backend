import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NOTIFICATION_EVENTS } from 'src/notification/events/notification.events';
import {
  NotificationType,
  RecipientType,
} from 'src/notification/enums/notification-type.enum';
import { BillingAgreement, Prisma } from 'generated/prisma/client';
import { PaystackTransaction } from 'src/paystack/paystack-client';
import {
  CheckoutSnapshot,
  readSettlementReview,
  REVIEW_PAYMENT_MESSAGE,
  SettlementReview,
} from 'src/payment/payment-snapshot.util';

import { safeDate } from 'src/payment/payment-checkout.util';
import { SubscriptionReceiptPayload } from 'src/payment/payment-receipt.types';

/** Settles a recurring charge on a bound agreement. */
@Injectable()
export class RecurringSettlementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async settleRecurringPayment(
    agreement: BillingAgreement,
    snapshot: CheckoutSnapshot,
    txData: PaystackTransaction,
    periodStart: Date,
    periodEnd: Date,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: agreement.ownerUserId },
    });
    if (!user)
      throw new ServiceUnavailableException(
        'Payment reconciliation is pending',
      );
    const lineItems = snapshot.lineItems;
    const planNames = lineItems.map((item) => item.name);
    const planPrices = lineItems.map((item) => ({
      name: item.name,
      price: item.monthlyAmount,
    }));
    const amount = Number(agreement.amountMinor) / 100;
    const paidAt = safeDate(txData.paid_at) ?? new Date();
    let invoiceNumber = 0;
    let requiresReview = false;
    let alreadyProcessed = false;
    let currentNextBilling = periodEnd;
    let appliedReview: SettlementReview | null = null;
    const recurringSnapshotBase = {
      ...snapshot,
      reference: txData.reference,
      createdAt: periodStart.toISOString(),
      billingAgreementId: agreement.id,
    };
    await this.prisma.$transaction(async (database) => {
      await database.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${agreement.companyId} FOR UPDATE`;
      const [currentCompany, currentAgreement, existing] = await Promise.all([
        database.company.findUnique({ where: { id: agreement.companyId } }),
        database.billingAgreement.findUnique({ where: { id: agreement.id } }),
        database.transaction.findUnique({
          where: { paystackRef: txData.reference },
        }),
      ]);
      if (!currentCompany || !currentAgreement) {
        throw new ServiceUnavailableException(
          'Payment reconciliation is pending',
        );
      }
      if (existing && existing.companyId !== agreement.companyId) {
        throw new BadRequestException({
          code: 'PAYMENT_MISMATCH',
          message: 'Reference belongs to another company',
        });
      }
      alreadyProcessed = existing?.status === 'Paid';
      const selectedMatch =
        currentCompany.selectedPlans.length === snapshot.selectedPlans.length &&
        snapshot.selectedPlans.every((id) =>
          currentCompany.selectedPlans.includes(id),
        );
      const newerPayments = await database.transaction.findMany({
        where: {
          companyId: agreement.companyId,
          status: 'Paid',
          paystackRef: {
            notIn: [txData.reference, agreement.checkoutReference],
          },
          date: currentAgreement.lastPaidAt
            ? { gt: currentAgreement.lastPaidAt }
            : { gt: paidAt },
          OR: [
            { type: 'subscription' },
            { type: 'one_time', description: { endsWith: 'Subscription' } },
          ],
        },
        orderBy: { date: 'desc' },
        select: { paystackRef: true, date: true, checkoutSnapshot: true },
      });
      const newer = newerPayments.find(
        (payment) => !readSettlementReview(payment.checkoutSnapshot),
      );
      // Days carried over from an early renewal put paidThrough past the
      // provider's own schedule, so the earlier of the two dates is the period
      // the provider last billed for.
      const billedThrough = [
        currentAgreement.paidThrough,
        currentAgreement.nextPaymentAt,
      ].flatMap((date) => (date ? [date.getTime()] : []));
      const outOfOrder =
        billedThrough.length > 0 &&
        periodEnd.getTime() <= Math.min(...billedThrough);
      const lateAfterCancel =
        !!currentAgreement.cancelRequestedAt &&
        periodStart.getTime() >= currentAgreement.cancelRequestedAt.getTime();
      requiresReview =
        !selectedMatch ||
        !!newer ||
        outOfOrder ||
        lateAfterCancel ||
        currentAgreement.status !== 'ACTIVE' ||
        !currentAgreement.autoRenew;
      appliedReview = requiresReview
        ? {
            requiresReview: true,
            reviewReason: 'OLDER_CHECKOUT_AFTER_NEWER_PAYMENT',
            reviewedAgainstReference:
              newer?.paystackRef ?? agreement.checkoutReference,
            reviewDetectedAt: new Date().toISOString(),
          }
        : null;
      // Keep carried-over days on top of each automatic period, otherwise the
      // first automatic charge would use them up.
      const carriedMs =
        currentCompany.nextBilling && currentAgreement.nextPaymentAt
          ? Math.max(
              0,
              currentCompany.nextBilling.getTime() -
                Math.max(
                  periodStart.getTime(),
                  currentAgreement.nextPaymentAt.getTime(),
                ),
            )
          : 0;
      currentNextBilling = new Date(
        Math.max(
          periodEnd.getTime() + carriedMs,
          currentCompany.nextBilling?.getTime() ?? 0,
        ),
      );
      const recurringSnapshot = {
        ...recurringSnapshotBase,
        ...(appliedReview ?? {}),
      };
      if (!alreadyProcessed) {
        if (
          existing &&
          ['Pending', 'Hidden', 'Resolved', 'Failed', 'Replaced'].includes(
            existing.status,
          )
        ) {
          const settled = await database.transaction.updateMany({
            where: { id: existing.id, status: existing.status },
            data: {
              companyId: agreement.companyId,
              amount,
              description: agreement.description,
              type: 'subscription',
              status: 'Paid',
              date: paidAt,
              checkoutSnapshot:
                recurringSnapshot as unknown as Prisma.InputJsonValue,
            },
          });
          if (settled.count !== 1)
            throw new ConflictException('Payment is already being recorded');
        } else if (!existing) {
          await database.transaction.create({
            data: {
              companyId: agreement.companyId,
              paystackRef: txData.reference,
              amount,
              description: agreement.description,
              type: 'subscription',
              status: 'Paid',
              date: paidAt,
              checkoutSnapshot:
                recurringSnapshot as unknown as Prisma.InputJsonValue,
            },
          });
        } else {
          throw new BadRequestException({
            code: 'PAYMENT_MISMATCH',
            message: 'Reference cannot be reconciled',
          });
        }
      }
      const invoice =
        (await database.invoice.findUnique({
          where: { paystackRef: txData.reference },
        })) ??
        (await database.invoice.create({
          data: {
            companyId: agreement.companyId,
            planNames,
            subtotal: amount,
            discount: 0,
            total: amount,
            billingCycle: 'monthly',
            paystackRef: txData.reference,
            paidAt,
            nextBilling: requiresReview ? null : currentNextBilling,
          },
        }));
      invoiceNumber = invoice.invoiceNumber;
      if (alreadyProcessed && existing) {
        appliedReview = readSettlementReview(existing.checkoutSnapshot);
        requiresReview = !!appliedReview;
      }
      const receipt: SubscriptionReceiptPayload = {
        companyId: currentCompany.id,
        companyName: currentCompany.name,
        companyAddress: currentCompany.address ?? null,
        companyEmail: user.email,
        firstName: user.firstName,
        planNames,
        planPrices,
        subtotal: amount,
        discount: 0,
        total: amount,
        billingCycle: 'monthly',
        paystackRef: txData.reference,
        paidAt: paidAt.toISOString(),
        invoiceNumber,
        nextBilling: requiresReview ? null : currentNextBilling.toISOString(),
        requiresReview,
      };
      await database.paymentReceiptDelivery.upsert({
        where: { reference: txData.reference },
        create: {
          reference: txData.reference,
          kind: 'subscription',
          payload: receipt,
        },
        update: {},
      });
      if (!alreadyProcessed && !requiresReview) {
        await database.company.update({
          where: { id: currentCompany.id },
          data: {
            nextBilling: currentNextBilling,
            paystackSubCode: agreement.subscriptionCode,
          },
        });
        await database.billingAgreement.updateMany({
          where: { id: agreement.id, status: 'ACTIVE', autoRenew: true },
          data: {
            lastPaidAt: paidAt,
            paidThrough: currentNextBilling,
            nextPaymentAt: periodEnd,
            nextRetryAt: null,
          },
        });
      } else if (!alreadyProcessed && requiresReview) {
        await database.billingAgreement.updateMany({
          where: { id: agreement.id, autoRenew: true },
          data: {
            status: 'REVIEW',
            ...(currentAgreement.cancelRequestedAt
              ? {
                  cancelRequestedAt: currentAgreement.cancelRequestedAt,
                  nextRetryAt: new Date(),
                }
              : {}),
            lastErrorCode: 'SUPERSEDED_RENEWAL_REQUIRES_REVIEW',
          },
        });
      }
    });
    if (alreadyProcessed) {
      return {
        message: 'Subscription renewal already recorded',
        alreadyProcessed: true,
        requiresReview,
        invoiceNumber,
      };
    }
    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.PAYMENT_SUCCESSFUL,
      title: requiresReview
        ? 'Payment Received for Review'
        : 'Subscription Renewed',
      message: requiresReview
        ? REVIEW_PAYMENT_MESSAGE
        : `Your subscription renewed through ${currentNextBilling.toLocaleDateString()}.`,
      companyId: agreement.companyId,
      recipientType: RecipientType.USER,
      metadata: { reference: txData.reference, amount, requiresReview },
    });
    return {
      message: requiresReview
        ? REVIEW_PAYMENT_MESSAGE
        : 'Subscription renewal recorded',
      alreadyProcessed: false,
      requiresReview,
      invoiceNumber,
    };
  }
}
