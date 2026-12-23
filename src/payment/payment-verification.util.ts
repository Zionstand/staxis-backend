import { BadRequestException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { VerifyPaymentDto } from 'src/payment/dto/verify-payment.dto';
import { computePeriodAmount } from 'src/utils/billing-cycle';
import { PaystackTransaction } from 'src/paystack/paystack-client';
import { CheckoutSnapshot } from 'src/payment/payment-snapshot.util';

import { signCheckout } from 'src/payment/payment-checkout.util';

/** A mobile checkout must carry the signature the server issued for it. */
export function assertSignedMobileCheckout(
  userId: string,
  dto: VerifyPaymentDto,
  metadata: Record<string, unknown> | undefined,
  checkout: Record<string, unknown> | undefined,
  savedCheckout: CheckoutSnapshot | null | undefined,
): void {
  const signature = metadata?.signature;
  if (
    !checkout ||
    typeof signature !== 'string' ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(signCheckout(checkout), 'hex'),
    ) ||
    checkout.userId !== userId ||
    checkout.reference !== dto.reference ||
    checkout.amount !== dto.amount ||
    checkout.discountAmount !== (dto.discountAmount ?? 0) ||
    checkout.billingCycle !== (dto.billingCycle ?? 'monthly') ||
    checkout.mode !== (dto.mode ?? 'replace') ||
    checkout.bundleId !== savedCheckout?.bundleId ||
    checkout.autoRenew !== savedCheckout?.autoRenew ||
    JSON.stringify(checkout.selectedPlans) !== JSON.stringify(dto.selectedPlans)
  ) {
    throw new BadRequestException(
      'Payment does not match the initialized checkout',
    );
  }
}

/** For checkouts the server did not sign, the charge must match its pricing. */
export async function assertServerPricing(
  prisma: PrismaService,
  dto: VerifyPaymentDto,
  txData: PaystackTransaction,
  validPlans: { price: number }[],
): Promise<void> {
  const cycle = dto.billingCycle ?? 'monthly';
  const monthlySubtotal = validPlans.reduce((sum, p) => sum + p.price, 0);
  const pricing = computePeriodAmount(monthlySubtotal, cycle);
  const bundleSavings =
    validPlans.length >= 2 ? Math.round(pricing.periodSubtotal * 0.075) : 0;
  const candidates = [
    { amount: pricing.finalAmount, discount: pricing.discountAmount },
    {
      amount: pricing.finalAmount - bundleSavings,
      discount: pricing.discountAmount + bundleSavings,
    },
  ];
  // Dashboard onboarding/marketing can use an explicit admin-priced bundle.
  const bundles = await prisma.bundle.findMany({
    where: { isActive: true },
    include: { plans: true },
  });
  for (const bundle of bundles) {
    if (
      bundle.plans.length === dto.selectedPlans.length &&
      bundle.plans.every((p) => dto.selectedPlans.includes(p.planId))
    ) {
      const bundlePricing = computePeriodAmount(bundle.bundlePrice, cycle);
      candidates.push({
        amount: bundlePricing.finalAmount,
        discount:
          Math.max(0, monthlySubtotal - bundle.bundlePrice) +
          bundlePricing.discountAmount,
      });
    }
  }
  if (
    !candidates.some(
      (price) =>
        Math.round(price.amount * 100) === txData.amount &&
        Math.round(price.discount * 100) ===
          Math.round((dto.discountAmount ?? 0) * 100),
    )
  ) {
    throw new BadRequestException(
      'Payment does not match server subscription pricing',
    );
  }
}
