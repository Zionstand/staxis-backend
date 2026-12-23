import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { BillingAgreement, Prisma } from 'generated/prisma/client';
import {
  isRecord,
  paystackRequest,
  PaystackTransaction,
  SubscriptionEventContext,
  verifyPaystack,
} from 'src/paystack/paystack-client';
import {
  CheckoutSnapshot,
  readCheckoutSnapshot,
  readSettlementReview,
  REVIEW_PAYMENT_MESSAGE,
} from 'src/payment/payment-snapshot.util';
import { PaymentSettlementService } from 'src/payment/payment-settlement.service';
import { RecurringSettlementService } from 'src/payment/recurring-settlement.service';
import { safeDate, snapshotDto } from 'src/payment/payment-checkout.util';

/** Binds provider subscription events to local agreements. */
@Injectable()
export class SubscriptionEventService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settlement: PaymentSettlementService,
    private readonly recurring: RecurringSettlementService,
  ) {}

  async reconcileSubscriptionEvent(event: SubscriptionEventContext) {
    const normalizedType = event.eventType.toLowerCase();
    if (
      normalizedType === 'subscription.disable' ||
      normalizedType === 'subscription.not_renew'
    ) {
      if (!event.subscriptionCode) {
        throw new ServiceUnavailableException({
          code: 'SUBSCRIPTION_ASSOCIATION_PENDING',
          message:
            'Subscription lifecycle event is missing its subscription code',
        });
      }
      const agreement = await this.prisma.billingAgreement.findFirst({
        where: { subscriptionCode: event.subscriptionCode },
      });
      if (!agreement) {
        throw new BadRequestException({
          code: 'PAYMENT_UNBOUND',
          message: 'Subscription is not bound',
        });
      }
      const provider = await paystackRequest<unknown>(
        `/subscription/${encodeURIComponent(event.subscriptionCode)}`,
      );
      const customer =
        isRecord(provider) && isRecord(provider.customer)
          ? provider.customer
          : {};
      if (
        !isRecord(provider) ||
        provider.subscription_code !== agreement.subscriptionCode ||
        !agreement.customerCode ||
        customer.customer_code !== agreement.customerCode ||
        (event.customerCode && event.customerCode !== agreement.customerCode)
      ) {
        throw new BadRequestException({
          code: 'PAYMENT_MISMATCH',
          message: 'Subscription lifecycle binding does not match',
        });
      }
      await this.prisma.billingAgreement.updateMany({
        where: { id: agreement.id, subscriptionCode: event.subscriptionCode },
        data: {
          autoRenew: false,
          ...(normalizedType === 'subscription.disable'
            ? { status: 'CANCELLED', cancelledAt: new Date() }
            : {}),
          nextRetryAt: null,
          lastErrorCode: null,
        },
      });
      return { updated: true, autoRenew: false };
    }
    if (normalizedType === 'subscription.create' && !event.reference) {
      return {
        ignored: true,
        reason: 'subscription-created-without-invoice-reference',
      };
    }
    if (!normalizedType.startsWith('invoice.')) {
      throw new BadRequestException({
        code: 'PAYMENT_UNBOUND',
        message: 'Subscription event does not establish an invoice payment',
      });
    }
    if (!event.reference || !event.subscriptionCode || !event.invoiceCode) {
      throw new ServiceUnavailableException({
        code: 'SUBSCRIPTION_ASSOCIATION_PENDING',
        message: 'Invoice event is missing verified subscription routing data',
      });
    }
    const agreement =
      (await this.prisma.billingAgreement.findFirst({
        where: { checkoutReference: event.reference },
      })) ??
      (await this.prisma.billingAgreement.findFirst({
        where: { subscriptionCode: event.subscriptionCode },
      }));
    const verified = await verifyPaystack(event.reference);
    if (verified.status !== 'success') {
      throw new ServiceUnavailableException({
        code: 'SUBSCRIPTION_TRANSACTION_PENDING',
        message: 'Invoice transaction is not yet confirmed by the provider',
      });
    }
    if (!agreement) {
      throw new BadRequestException({
        code: 'PAYMENT_UNBOUND',
        message: 'Successful subscription charge has no saved agreement',
      });
    }
    if (
      agreement.subscriptionCode &&
      agreement.subscriptionCode !== event.subscriptionCode
    ) {
      throw new BadRequestException({
        code: 'PAYMENT_MISMATCH',
        message: 'Invoice event belongs to another subscription',
      });
    }
    const initialCheckout = agreement.checkoutReference === event.reference;
    if (initialCheckout && agreement.status === 'PENDING') {
      const snapshot = readCheckoutSnapshot(agreement.checkoutSnapshot);
      if (
        !snapshot ||
        !snapshot.autoRenew ||
        snapshot.selectedPlans.length !== 1 ||
        snapshot.billingCycle !== 'monthly' ||
        snapshot.mode !== 'replace' ||
        snapshot.bundleId
      ) {
        throw new BadRequestException({
          code: 'PAYMENT_MISMATCH',
          message: 'Saved checkout is not eligible for recurring billing',
        });
      }
      const providerSubscription = await paystackRequest<unknown>(
        `/subscription/${encodeURIComponent(event.subscriptionCode)}`,
      );
      this.assertSubscriptionBinding(
        agreement,
        providerSubscription,
        event,
        verified,
        snapshot,
      );
      const settlement = await this.settlement.verifyBoundPayment(
        agreement.ownerUserId,
        snapshotDto(event.reference, snapshot),
        true,
      );
      const nextPaymentAt = safeDate(
        (providerSubscription as Record<string, unknown>).next_payment_date,
      );
      // Binding can arrive after a later purchase. Serialize it with entitlement
      // writes before changing the company's active provider subscription.
      const bindingReview = await this.prisma.$transaction(async (database) => {
        await database.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${agreement.companyId} FOR UPDATE`;
        const [company, current] = await Promise.all([
          database.company.findUnique({ where: { id: agreement.companyId } }),
          database.billingAgreement.findUnique({ where: { id: agreement.id } }),
        ]);
        if (!company || !current)
          throw new ServiceUnavailableException(
            'Subscription binding is pending',
          );
        if (
          current.subscriptionCode &&
          current.subscriptionCode !== event.subscriptionCode
        )
          throw new BadRequestException({
            code: 'PAYMENT_MISMATCH',
            message: 'Agreement is bound to another subscription',
          });
        if (current.status !== 'PENDING' || current.subscriptionCode)
          return current.status === 'REVIEW';
        const confirmed = await database.transaction.findMany({
          where: {
            companyId: agreement.companyId,
            status: 'Paid',
            paystackRef: { not: event.reference },
            OR: [
              { type: 'subscription' },
              { type: 'one_time', description: { endsWith: 'Subscription' } },
            ],
          },
          select: { paystackRef: true, date: true, checkoutSnapshot: true },
        });
        const incomingTime = Date.parse(snapshot.createdAt);
        const newer = confirmed.find((payment) => {
          if (readSettlementReview(payment.checkoutSnapshot)) return false;
          const checkout = readCheckoutSnapshot(payment.checkoutSnapshot);
          const created = Date.parse(checkout?.createdAt ?? '');
          return (
            (Number.isFinite(created) ? created : payment.date.getTime()) >=
            incomingTime
          );
        });
        const selectionChanged =
          company.selectedPlans.length !== snapshot.selectedPlans.length ||
          !snapshot.selectedPlans.every((id) =>
            company.selectedPlans.includes(id),
          ) ||
          company.subscriptionType !== snapshot.billingCycle;
        const review =
          !!(settlement as { requiresReview?: boolean }).requiresReview ||
          !!newer ||
          selectionChanged;
        await database.billingAgreement.updateMany({
          where: { id: current.id, status: 'PENDING', subscriptionCode: null },
          data: {
            subscriptionCode: event.subscriptionCode,
            customerCode: verified.customer?.customer_code,
            authorizationSignature: verified.authorization?.signature,
            status: review ? 'REVIEW' : 'ACTIVE',
            lastPaidAt: safeDate(verified.paid_at) ?? new Date(),
            paidThrough: company.nextBilling ?? nextPaymentAt,
            nextPaymentAt,
            ...(current.cancelRequestedAt ? { nextRetryAt: new Date() } : {}),
          },
        });
        if (!review)
          await database.company.update({
            where: { id: agreement.companyId },
            data: {
              paystackSubCode: event.subscriptionCode,
              paystackCustomerCode: verified.customer?.customer_code,
            },
          });
        else if (newer || selectionChanged)
          await database.transaction.updateMany({
            where: {
              paystackRef: event.reference,
              status: 'Paid',
              companyId: agreement.companyId,
            },
            data: {
              checkoutSnapshot: {
                ...snapshot,
                requiresReview: true,
                reviewReason: 'OLDER_CHECKOUT_AFTER_NEWER_PAYMENT',
                reviewedAgainstReference:
                  newer?.paystackRef ?? 'current-company-selection',
                reviewDetectedAt: new Date().toISOString(),
              } as unknown as Prisma.InputJsonValue,
            },
          });
        return review;
      });
      return bindingReview
        ? {
            ...settlement,
            requiresReview: true,
            message: REVIEW_PAYMENT_MESSAGE,
          }
        : settlement;
    }
    if (
      !agreement.subscriptionCode ||
      agreement.subscriptionCode !== event.subscriptionCode
    ) {
      throw new BadRequestException({
        code: 'PAYMENT_UNBOUND',
        message:
          'Successful invoice is not tied to an active billing agreement',
      });
    }
    const snapshot = readCheckoutSnapshot(agreement.checkoutSnapshot);
    if (!snapshot) {
      throw new BadRequestException({
        code: 'PAYMENT_MISMATCH',
        message: 'Saved billing agreement snapshot is invalid',
      });
    }
    const periodStart = safeDate(event.periodStart);
    const periodEnd = safeDate(event.periodEnd);
    const now = Date.now();
    if (
      !periodStart ||
      !periodEnd ||
      periodEnd.getTime() <= periodStart.getTime() ||
      periodStart.getTime() > now + 24 * 60 * 60 * 1000 ||
      periodEnd.getTime() > now + 45 * 24 * 60 * 60 * 1000 ||
      periodEnd.getTime() - periodStart.getTime() < 25 * 24 * 60 * 60 * 1000 ||
      periodEnd.getTime() - periodStart.getTime() > 35 * 24 * 60 * 60 * 1000
    ) {
      throw new BadRequestException({
        code: 'PAYMENT_MISMATCH',
        message: 'Invoice period is invalid for monthly renewal',
      });
    }
    const providerSubscription = await paystackRequest<unknown>(
      `/subscription/${encodeURIComponent(event.subscriptionCode)}`,
    );
    this.assertSubscriptionBinding(
      agreement,
      providerSubscription,
      event,
      verified,
      snapshot,
    );
    return this.recurring.settleRecurringPayment(
      agreement,
      snapshot,
      verified,
      periodStart,
      periodEnd,
    );
  }

  private assertSubscriptionBinding(
    agreement: BillingAgreement,
    providerValue: unknown,
    event: SubscriptionEventContext,
    transaction: PaystackTransaction,
    snapshot: CheckoutSnapshot,
  ) {
    const provider = isRecord(providerValue) ? providerValue : {};
    const customer = isRecord(provider.customer) ? provider.customer : {};
    const plan = isRecord(provider.plan) ? provider.plan : {};
    const authorization = isRecord(provider.authorization)
      ? provider.authorization
      : {};
    const txAuthorization = transaction.authorization;
    if (
      transaction.reference !== event.reference ||
      transaction.amount !== Number(agreement.amountMinor) ||
      transaction.currency !== agreement.currency ||
      transaction.customer?.email?.toLowerCase() !==
        snapshot.payerEmail?.toLowerCase() ||
      transaction.customer?.customer_code !== event.customerCode ||
      (event.customerCode !== agreement.customerCode &&
        agreement.customerCode !== null) ||
      provider.subscription_code !== event.subscriptionCode ||
      customer.customer_code !== event.customerCode ||
      typeof customer.email !== 'string' ||
      customer.email.toLowerCase() !== snapshot.payerEmail?.toLowerCase() ||
      plan.plan_code !== agreement.planCode ||
      plan.amount !== Number(agreement.amountMinor) ||
      plan.currency !== agreement.currency ||
      plan.interval !== 'monthly' ||
      provider.amount !== Number(agreement.amountMinor) ||
      typeof authorization.signature !== 'string' ||
      !txAuthorization?.signature ||
      authorization.signature !== txAuthorization.signature ||
      (agreement.authorizationSignature &&
        authorization.signature !== agreement.authorizationSignature)
    ) {
      throw new BadRequestException({
        code: 'PAYMENT_MISMATCH',
        message:
          'Provider subscription does not match the saved billing agreement',
      });
    }
  }
}
