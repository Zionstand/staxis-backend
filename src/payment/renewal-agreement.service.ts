import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { BillingAgreement } from 'generated/prisma/client';
import { isRecord, paystackRequest } from 'src/paystack/paystack-client';

/** Customer-facing renewal agreements and cancellation. */
@Injectable()
export class RenewalAgreementService {
  constructor(private readonly prisma: PrismaService) {}

  async getRenewalAgreements(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    if (!user?.companyId) return { agreements: [] };
    const agreements = await this.prisma.billingAgreement.findMany({
      where: { companyId: user.companyId },
      orderBy: { createdAt: 'desc' },
    });
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        paystackSubCode: true,
        nextBilling: true,
        selectedPlans: true,
      },
    });
    const projected = agreements.map((agreement) => ({
      id: agreement.id,
      status: agreement.status,
      autoRenew: agreement.autoRenew,
      isCurrent:
        !!company?.paystackSubCode &&
        agreement.subscriptionCode === company.paystackSubCode,
      cancellationPending: !!agreement.cancelRequestedAt && agreement.autoRenew,
      paidThrough: agreement.paidThrough,
      nextPaymentAt: agreement.nextPaymentAt,
      description: agreement.description,
      canCancel: agreement.autoRenew && agreement.status !== 'CANCELLED',
    }));
    if (
      company?.paystackSubCode &&
      !agreements.some(
        (agreement) => agreement.subscriptionCode === company.paystackSubCode,
      )
    ) {
      projected.unshift({
        id: `legacy:${user.companyId}`,
        status: 'ACTIVE',
        autoRenew: true,
        isCurrent: true,
        cancellationPending: false,
        paidThrough: company.nextBilling,
        nextPaymentAt: company.nextBilling,
        description: 'Current monthly subscription',
        canCancel: true,
      });
    }
    return { agreements: projected };
  }

  async cancelRenewal(userId: string, agreementId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true, email: true },
    });
    if (!user?.companyId) throw new NotFoundException('Renewal not found');
    let agreement = await this.prisma.billingAgreement.findFirst({
      where: { id: agreementId, companyId: user.companyId },
    });
    if (!agreement && agreementId === `legacy:${user.companyId}`) {
      agreement = await this.createLegacyAgreement(userId, user.companyId);
    }
    if (!agreement || agreement.companyId !== user.companyId) {
      throw new NotFoundException('Renewal not found');
    }
    if (
      agreement.status === 'CANCELLED' ||
      (!agreement.autoRenew && agreement.cancelledAt)
    ) {
      return this.publicAgreement(agreement);
    }
    if (!agreement.cancelRequestedAt) {
      const requestedAt = new Date();
      await this.prisma.billingAgreement.updateMany({
        where: { id: agreement.id, companyId: user.companyId, autoRenew: true },
        data: { cancelRequestedAt: requestedAt, nextRetryAt: requestedAt },
      });
      agreement = { ...agreement, cancelRequestedAt: requestedAt };
    }
    await this.tryCompleteCancellation(agreement);
    const latest = await this.prisma.billingAgreement.findUnique({
      where: { id: agreement.id },
    });
    return this.publicAgreement(latest ?? agreement);
  }

  private publicAgreement(agreement: BillingAgreement) {
    return {
      id: agreement.id,
      status: agreement.status,
      autoRenew: agreement.autoRenew,
      cancellationPending: !!agreement.cancelRequestedAt && agreement.autoRenew,
      paidThrough: agreement.paidThrough,
      nextPaymentAt: agreement.nextPaymentAt,
      description: agreement.description,
      canCancel: agreement.autoRenew && agreement.status !== 'CANCELLED',
    };
  }

  private async createLegacyAgreement(userId: string, companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });
    if (!company?.paystackSubCode)
      throw new NotFoundException('Renewal not found');
    return this.prisma.billingAgreement.create({
      data: {
        companyId,
        ownerUserId: userId,
        checkoutReference: `legacy-cancel-${companyId}-${company.paystackSubCode}`,
        description: 'Current monthly subscription',
        amountMinor: BigInt(
          Math.max(0, Math.round((company.amount ?? 0) * 100)),
        ),
        currency: 'NGN',
        planCode: 'legacy-pending-validation',
        subscriptionCode: company.paystackSubCode,
        customerCode: company.paystackCustomerCode,
        checkoutSnapshot: {
          version: 0,
          legacyCancellationOnly: true,
        },
        status: 'ACTIVE',
        autoRenew: true,
        paidThrough: company.nextBilling,
        nextPaymentAt: company.nextBilling,
        cancelRequestedAt: new Date(),
        nextRetryAt: new Date(),
      },
    });
  }

  private async tryCompleteCancellation(
    agreement: BillingAgreement,
  ): Promise<void> {
    if (!agreement.cancelRequestedAt || !agreement.autoRenew) return;
    if (!agreement.subscriptionCode) {
      await this.prisma.billingAgreement.updateMany({
        where: {
          id: agreement.id,
          autoRenew: true,
          cancelRequestedAt: { not: null },
        },
        data: {
          lastErrorCode: 'SUBSCRIPTION_BINDING_PENDING',
          nextRetryAt: new Date(Date.now() + 5 * 60_000),
        },
      });
      return;
    }
    try {
      const subscription = await paystackRequest<unknown>(
        `/subscription/${encodeURIComponent(agreement.subscriptionCode)}`,
      );
      if (!isRecord(subscription)) throw new Error('invalid-subscription');
      const customer = isRecord(subscription.customer)
        ? subscription.customer
        : {};
      // Cancellation is authorized by the server-owned subscription/customer binding.
      // Catalogue prices and the caller's email may have changed since checkout.
      if (
        subscription.subscription_code !== agreement.subscriptionCode ||
        !agreement.customerCode ||
        customer.customer_code !== agreement.customerCode
      ) {
        throw new Error('subscription-binding-mismatch');
      }
      const emailToken = subscription.email_token;
      if (typeof emailToken !== 'string' || !emailToken) {
        throw new Error('subscription-token-unavailable');
      }
      await paystackRequest<unknown>('/subscription/disable', {
        method: 'POST',
        body: JSON.stringify({
          code: agreement.subscriptionCode,
          token: emailToken,
        }),
      });
      await this.prisma.billingAgreement.updateMany({
        where: {
          id: agreement.id,
          cancelRequestedAt: { not: null },
          autoRenew: true,
        },
        data: {
          status: 'CANCELLED',
          autoRenew: false,
          cancelledAt: new Date(),
          nextRetryAt: null,
          lastErrorCode: null,
        },
      });
    } catch (error) {
      await this.prisma.billingAgreement
        .updateMany({
          where: {
            id: agreement.id,
            autoRenew: true,
            cancelRequestedAt: { not: null },
          },
          data: {
            lastErrorCode:
              (error as { response?: { code?: string } })?.response?.code ??
              'CANCELLATION_PENDING',
            nextRetryAt: new Date(Date.now() + 5 * 60_000),
          },
        })
        .catch(() => undefined);
    }
  }

  async retryRenewalCancellations(): Promise<void> {
    const agreements = await this.prisma.billingAgreement.findMany({
      where: {
        autoRenew: true,
        cancelRequestedAt: { not: null },
        status: { in: ['ACTIVE', 'PENDING', 'REVIEW'] },
        OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: new Date() } }],
      },
      orderBy: { cancelRequestedAt: 'asc' },
      take: 5,
    });
    for (const agreement of agreements)
      await this.tryCompleteCancellation(agreement);
  }
}
