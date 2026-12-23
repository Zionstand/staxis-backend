import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { VerifyPaymentDto } from 'src/payment/dto/verify-payment.dto';
import { MailService } from 'src/mail/mail.service';
import { AdminPaymentNotificationEmail } from 'emails/admin-payment-notification-email';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NOTIFICATION_EVENTS } from 'src/notification/events/notification.events';
import { PORTAL_EVENTS } from 'src/portal/portal-events';
import {
  NotificationType,
  RecipientType,
} from 'src/notification/enums/notification-type.enum';
import {
  isRecord,
  PaystackTransaction,
  verifyPaystack,
} from 'src/paystack/paystack-client';
import {
  readCheckoutSnapshot,
  readSettlementReview,
  REVIEW_PAYMENT_MESSAGE,
} from 'src/payment/payment-snapshot.util';
import {
  AWAITING_TRANSFER,
  EXPIRED_TRANSFER,
  SETTLEABLE_STATUSES,
} from 'src/payment/bank-transfer.util';
import { PaymentReceiptService } from 'src/payment/payment-receipt.service';
import { SubscriptionActivationService } from 'src/payment/subscription-activation.service';
import { ownedCheckout, snapshotDto } from 'src/payment/payment-checkout.util';
import {
  assertServerPricing,
  assertSignedMobileCheckout,
} from 'src/payment/payment-verification.util';

/** Checks provider evidence for a charge before it is settled. */
@Injectable()
export class PaymentSettlementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receipts: PaymentReceiptService,
    private readonly activation: SubscriptionActivationService,
    private readonly eventEmitter: EventEmitter2,
    private readonly mail: MailService,
  ) {}

  async verifyBoundPayment(
    userId: string,
    dto: VerifyPaymentDto,
    trustedWorker = false,
    transferEvidence?: PaystackTransaction,
  ) {
    // A bank transfer has no provider record to look up. Staff confirmation
    // supplies server-built evidence that goes through every check below.
    const txData = transferEvidence ?? (await verifyPaystack(dto.reference));
    const settleableStatuses: string[] = transferEvidence
      ? [...SETTLEABLE_STATUSES, AWAITING_TRANSFER, EXPIRED_TRANSFER]
      : [...SETTLEABLE_STATUSES];

    if (txData.status !== 'success') {
      if (['failed', 'abandoned'].includes(txData.status)) {
        const failed = await this.prisma.transaction.findUnique({
          where: { paystackRef: dto.reference },
        });
        const failedSnapshot = readCheckoutSnapshot(failed?.checkoutSnapshot);
        if (
          failed &&
          failedSnapshot?.ownerUserId === userId &&
          failedSnapshot.reference === dto.reference &&
          ['Pending', 'Hidden', 'Resolved'].includes(failed.status)
        ) {
          await this.prisma.transaction.updateMany({
            where: { id: failed.id, status: failed.status },
            data: { status: 'Failed' },
          });
        }
      }
      throw new BadRequestException({
        message: 'Payment has not completed successfully',
        code: 'PAYMENT_NOT_SUCCESSFUL',
        paymentStatus: txData.status ?? 'unknown',
      });
    }

    // 2. Find user + company
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { company: true },
    });

    if (!user) throw new NotFoundException('User not found');

    const existing = await this.prisma.transaction.findUnique({
      where: { paystackRef: dto.reference },
    });
    const savedCheckout = readCheckoutSnapshot(existing?.checkoutSnapshot);
    const ownerCompanyChanged =
      !!existing && existing.companyId !== user.companyId;
    if (existing) {
      if (
        ((!user.companyId || ownerCompanyChanged) && !trustedWorker) ||
        (savedCheckout && savedCheckout.ownerUserId !== userId)
      ) {
        throw new BadRequestException(
          'Payment does not belong to this company',
        );
      }
      if (existing.status === 'Paid') {
        if (savedCheckout)
          await this.receipts.repairPaidInvoice(existing, savedCheckout);
        const review = readSettlementReview(existing.checkoutSnapshot);
        return {
          message: review ? REVIEW_PAYMENT_MESSAGE : 'Payment already recorded',
          alreadyProcessed: true,
          requiresReview: !!review,
        };
      }
      if (!settleableStatuses.includes(existing.status) || !savedCheckout) {
        throw new BadRequestException('Payment cannot be settled');
      }
    }
    if (
      txData.reference !== dto.reference ||
      txData.currency !== 'NGN' ||
      typeof txData.amount !== 'number' ||
      !Number.isSafeInteger(txData.amount) ||
      txData.amount <= 0 ||
      txData.customer?.email?.toLowerCase() !==
        (savedCheckout?.payerEmail ?? user.email).toLowerCase()
    ) {
      throw new BadRequestException(
        'Payment currency, amount or customer does not match',
      );
    }
    let metadata: Record<string, unknown> | undefined;
    if (isRecord(txData.metadata)) metadata = txData.metadata;
    else if (typeof txData.metadata === 'string') {
      try {
        const parsed: unknown = JSON.parse(txData.metadata);
        if (isRecord(parsed)) metadata = parsed;
      } catch {
        metadata = undefined;
      }
    }
    const metadataCheckout = isRecord(metadata?.checkout)
      ? metadata.checkout
      : undefined;
    const initializedMobile =
      dto.reference.startsWith('staxis-mobile-') ||
      metadataCheckout?.kind === 'staxis-mobile-subscription';
    if (initializedMobile) {
      assertSignedMobileCheckout(
        userId,
        dto,
        metadata,
        metadataCheckout,
        savedCheckout,
      );
    }
    if (Math.round(dto.amount * 100) !== txData.amount) {
      throw new BadRequestException(
        'Payment amount does not match the amount charged',
      );
    }
    if (
      savedCheckout &&
      (savedCheckout.reference !== dto.reference ||
        savedCheckout.amount !== dto.amount ||
        savedCheckout.discountAmount !== (dto.discountAmount ?? 0) ||
        savedCheckout.billingCycle !== (dto.billingCycle ?? 'monthly') ||
        JSON.stringify(savedCheckout.selectedPlans) !==
          JSON.stringify(dto.selectedPlans))
    ) {
      throw new BadRequestException('Payment does not match saved checkout');
    }
    if (ownerCompanyChanged && trustedWorker && existing && savedCheckout) {
      return this.receipts.recordTransferredOwnerPayment(
        existing,
        savedCheckout,
        user,
      );
    }
    dto.amount = txData.amount / 100;
    const validPlans = await this.prisma.plan.findMany({
      where: { id: { in: dto.selectedPlans } },
    });
    if (
      !validPlans.length ||
      validPlans.length !== dto.selectedPlans.length ||
      new Set(validPlans.map((p) => p.trackId)).size !== validPlans.length
    ) {
      throw new BadRequestException('Invalid subscription plan selection');
    }
    if (!initializedMobile) {
      await assertServerPricing(this.prisma, dto, txData, validPlans);
    }
    const result = await this.activation.activate({
      userId,
      dto,
      txData,
      user,
      existing,
      savedCheckout,
      settleableStatuses,
      transferEvidence,
    });
    if (result.duplicate) return result.duplicate;
    const {
      companyId,
      company,
      cycle,
      cycleLabel,
      planNames,
      effectivePlanIds,
      effectivePlanNames,
      nextBilling,
      paidAt,
      firstPayment,
      settlementReview,
      updatedUser,
    } = result;

    // 6. Fire notifications (non-blocking)
    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.PAYMENT_SUCCESSFUL,
      title: 'Payment Successful',
      message: settlementReview
        ? REVIEW_PAYMENT_MESSAGE
        : `Your payment of ₦${dto.amount.toLocaleString()} was confirmed. Subscription is now active.`,
      userId,
      companyId,
      recipientType: RecipientType.USER,
      metadata: {
        reference: dto.reference,
        amount: dto.amount,
        plans: planNames,
        requiresReview: !!settlementReview,
      },
    });

    if (!settlementReview) {
      this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
        type: NotificationType.PLAN_SUBSCRIBED,
        title: 'Subscription Activated',
        message: `Your company is now subscribed to: ${effectivePlanNames.join(', ')}.`,
        companyId,
        recipientType: RecipientType.USER,
        metadata: {
          plans: effectivePlanIds,
          purchased: dto.selectedPlans,
          billingCycle: cycle,
          nextBilling,
        },
      });
      // Lets the portal create this company's client. After commit, so a rolled-back payment
      // never reaches it; the portal re-checks paymentVerified itself.
      if (firstPayment) {
        this.eventEmitter.emit(PORTAL_EVENTS.COMPANY_PAID, { companyId });
      }
    }

    // 8. Invoice and receipt delivery are durably recorded inside settlement.
    try {
      await this.mail.sendAdminMail({
        subject: settlementReview
          ? `Payment Requires Review | ${company.name}`
          : `New Payment Received | ${company.name} (${cycleLabel})`,
        html: AdminPaymentNotificationEmail({
          userFirstName: user.firstName,
          userLastName: user.lastName,
          userEmail: user.email,
          companyName: company.name,
          planNames,
          amount: dto.amount,
          billingCycle: cycle,
          reference: dto.reference,
          paidAt,
          requiresReview: !!settlementReview,
        }),
      });
    } catch (error) {
      console.error('Payment email delivery failed:', error);
    }

    return {
      message: settlementReview
        ? REVIEW_PAYMENT_MESSAGE
        : 'Payment verified and subscription activated',
      requiresReview: !!settlementReview,
      user: updatedUser,
    };
  }

  async verifyPayment(userId: string, dto: VerifyPaymentDto) {
    const { snapshot } = await ownedCheckout(
      this.prisma,
      userId,
      dto.reference,
    );
    return this.verifyBoundPayment(
      userId,
      snapshotDto(dto.reference, snapshot),
    );
  }

  async reconcileReference(reference: string) {
    const existing = await this.prisma.transaction.findUnique({
      where: { paystackRef: reference },
    });
    const snapshot = readCheckoutSnapshot(existing?.checkoutSnapshot);
    if (!existing || !snapshot || snapshot.reference !== reference) {
      throw new NotFoundException('Saved checkout not found');
    }
    if (existing.status === 'Paid') {
      await this.receipts.repairPaidInvoice(existing, snapshot);
      return {
        alreadyProcessed: true,
        requiresReview: !!readSettlementReview(existing.checkoutSnapshot),
      };
    }
    if (
      !['Pending', 'Hidden', 'Resolved', 'Failed', 'Replaced'].includes(
        existing.status,
      )
    ) {
      throw new ConflictException('Payment cannot be settled');
    }
    return this.verifyBoundPayment(
      snapshot.ownerUserId,
      snapshotDto(reference, snapshot),
      true,
    );
  }
}
