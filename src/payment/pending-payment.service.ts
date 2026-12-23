import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { Prisma } from 'generated/prisma/client';
import { ResolvePaymentDto } from 'src/payment/dto/resolve-payment.dto';
import {
  CheckoutSnapshot,
  publicTransaction,
  readCheckoutSnapshot,
  readSettlementReview,
  REVIEW_PAYMENT_MESSAGE,
} from 'src/payment/payment-snapshot.util';

import { ownedCheckout } from 'src/payment/payment-checkout.util';

/** Saved checkouts a customer can resume, hide or resolve. */
@Injectable()
export class PendingPaymentService {
  constructor(private readonly prisma: PrismaService) {}

  async getPendingPayments(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    if (!user?.companyId) return { transactions: [] };
    const transactions = await this.prisma.transaction.findMany({
      where: {
        companyId: user.companyId,
        status: 'Pending',
        checkoutSnapshot: { path: ['ownerUserId'], equals: userId },
      },
      orderBy: { date: 'desc' },
      take: 50,
    });
    return {
      transactions: transactions.map((item) => publicTransaction(item, userId)),
    };
  }

  async getPendingPayment(userId: string, reference: string) {
    const { transaction, snapshot } = await ownedCheckout(
      this.prisma,
      userId,
      reference,
    );
    if (transaction.status === 'Paid') {
      const review = readSettlementReview(transaction.checkoutSnapshot);
      throw new ConflictException({
        code: 'PAYMENT_ALREADY_PAID',
        message: review
          ? REVIEW_PAYMENT_MESSAGE
          : 'This payment has already been confirmed',
        requiresReview: !!review,
      });
    }
    if (transaction.status !== 'Pending') {
      throw new ConflictException({
        code: 'CHECKOUT_CLOSED',
        message: 'This checkout was closed. You can start a new payment',
      });
    }
    return {
      authorizationUrl: snapshot.authorizationUrl,
      reference: snapshot.reference,
      amount: snapshot.amount,
      discountAmount: snapshot.discountAmount,
      subtotal: snapshot.subtotal,
      bundleDiscount: snapshot.bundleDiscount,
      cycleDiscount: snapshot.cycleDiscount,
      lineItems: snapshot.lineItems,
      billingCycle: snapshot.billingCycle,
      selectedPlans: snapshot.selectedPlans,
      mode: snapshot.mode,
      ...(snapshot.callbackUrl ? { callbackUrl: snapshot.callbackUrl } : {}),
      status: 'Pending',
      canResume: true,
    };
  }

  async hidePendingPayment(userId: string, reference: string) {
    const { transaction, snapshot } = await ownedCheckout(
      this.prisma,
      userId,
      reference,
    );
    if (transaction.status === 'Hidden') {
      return { message: 'Pending payment removed from your list' };
    }
    if (transaction.status !== 'Pending') {
      throw new ConflictException({
        code: 'CHECKOUT_CLOSED',
        message: 'Only pending payments can be removed',
      });
    }
    const updated = await this.prisma.transaction.updateMany({
      where: { id: transaction.id, status: 'Pending' },
      data: {
        status: 'Hidden',
        checkoutSnapshot: {
          ...snapshot,
          hiddenAt: new Date().toISOString(),
          hiddenBy: userId,
        } as unknown as Prisma.InputJsonValue,
      },
    });
    if (updated.count !== 1) {
      throw new ConflictException({
        code: 'CHECKOUT_CHANGED',
        message: 'Payment changed. Refresh and try again',
      });
    }
    return { message: 'Pending payment removed from your list' };
  }

  async resolvePendingPayment(
    actorUserId: string,
    reference: string,
    dto: ResolvePaymentDto,
  ) {
    const actor = await this.prisma.user.findUnique({
      where: { id: actorUserId },
      include: { admin: true },
    });
    if (
      actor?.role !== 'ADMIN' ||
      !['ADMIN', 'SUPER_ADMIN'].includes(actor.admin?.position ?? '')
    ) {
      throw new ForbiddenException('Administrator permission is required');
    }
    if (
      !['CUSTOMER_DECLINED', 'CUSTOMER_MISTAKE', 'FAILED'].includes(
        dto.reason,
      ) ||
      !dto.note?.trim() ||
      dto.note.trim().length > 1000
    ) {
      throw new BadRequestException(
        'Select a reason and add a resolution note',
      );
    }
    const transaction = await this.prisma.transaction.findUnique({
      where: { paystackRef: reference },
    });
    const snapshot = readCheckoutSnapshot(transaction?.checkoutSnapshot);
    if (!transaction || !snapshot || snapshot.reference !== reference) {
      throw new NotFoundException('Saved checkout not found');
    }
    if (!['Pending', 'Hidden', 'Failed'].includes(transaction.status)) {
      throw new ConflictException('Only pending payments can be resolved');
    }
    const resolved: CheckoutSnapshot = {
      ...snapshot,
      resolution: {
        reason: dto.reason,
        note: dto.note.trim(),
        at: new Date().toISOString(),
        actor: {
          id: actor.id,
          firstName: actor.firstName,
          lastName: actor.lastName,
        },
      },
    };
    // Administrative closure records intent, not a Paystack cancellation or
    // failure. A later verified payment can still settle this exact reference.
    const updated = await this.prisma.transaction.updateMany({
      where: { id: transaction.id, status: transaction.status },
      data: {
        status: 'Resolved',
        checkoutSnapshot: resolved as unknown as Prisma.InputJsonValue,
      },
    });
    if (updated.count !== 1) {
      throw new ConflictException('Payment changed. Refresh and try again');
    }
    return publicTransaction({
      ...transaction,
      status: 'Resolved',
      checkoutSnapshot: resolved,
    });
  }
}
