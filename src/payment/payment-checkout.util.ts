import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { VerifyPaymentDto } from 'src/payment/dto/verify-payment.dto';
import {
  CheckoutSnapshot,
  readCheckoutSnapshot,
} from 'src/payment/payment-snapshot.util';

export function signCheckout(metadata: Record<string, unknown>): string {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret)
    throw new ServiceUnavailableException('Payments are not configured');
  const keys = [
    'kind',
    'reference',
    'userId',
    'selectedPlans',
    'billingCycle',
    'amount',
    'discountAmount',
    'mode',
  ];
  // Keep signatures on already-saved mobile attempts verifiable across this
  // forward-only rollout while covering new recurring/bundle choices.
  if ('bundleId' in metadata || 'autoRenew' in metadata) {
    keys.push('bundleId', 'autoRenew');
  }
  return createHmac('sha256', secret)
    .update(JSON.stringify(keys.map((key) => metadata[key])))
    .digest('hex');
}

export function safeDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function snapshotDto(
  reference: string,
  snapshot: CheckoutSnapshot,
): VerifyPaymentDto {
  return {
    reference,
    selectedPlans: [...snapshot.selectedPlans],
    amount: snapshot.amount,
    discountAmount: snapshot.discountAmount,
    billingCycle: snapshot.billingCycle,
    mode: snapshot.mode,
  };
}

export async function ownedCheckout(
  prisma: PrismaService,
  userId: string,
  reference: string,
) {
  const [user, transaction] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    }),
    prisma.transaction.findUnique({
      where: { paystackRef: reference },
    }),
  ]);
  const snapshot = readCheckoutSnapshot(transaction?.checkoutSnapshot);
  if (
    !user?.companyId ||
    !transaction ||
    transaction.companyId !== user.companyId ||
    !snapshot ||
    snapshot.ownerUserId !== userId ||
    snapshot.reference !== reference
  ) {
    // Do not reveal whether a reference belongs to another user/company.
    throw new NotFoundException({
      code: 'CHECKOUT_NOT_FOUND',
      message: 'Saved checkout not found',
    });
  }
  return { transaction, snapshot };
}
