import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { InitializePaymentDto } from 'src/payment/dto/initialize-payment.dto';
import slugify from 'slugify';
import { PrismaService } from 'src/prisma/prisma.service';
import { generateCompanyId } from 'src/utils/company.util';
import { computePeriodAmount } from 'src/utils/billing-cycle';
import { Prisma } from 'generated/prisma/client';
import {
  assertCheckoutUrl,
  initializePaystack,
  isRecord,
  paystackRequest,
} from 'src/paystack/paystack-client';
import {
  CheckoutSnapshot,
  readCheckoutSnapshot,
  readSettlementReview,
  sameCheckoutPurchase,
} from 'src/payment/payment-snapshot.util';

import { signCheckout } from 'src/payment/payment-checkout.util';

/** Server pricing and hosted checkout initialization. */
@Injectable()
export class PaymentCheckoutService {
  constructor(private readonly prisma: PrismaService) {}

  async getCheckoutContext(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        company: {
          select: {
            id: true,
            name: true,
            status: true,
            paymentVerified: true,
            selectedPlans: true,
            subscriptionType: true,
            nextBilling: true,
          },
        },
      },
    });

    if (!user) throw new NotFoundException('User not found');

    const company = user.company;

    // The dashboard modal routes visitors without company information through
    // onboarding; mobile checkout can create a placeholder when payment settles.
    if (!company) {
      return {
        email: user.email,
        hasCompany: false,
        canPayNow: false,
        currentPlans: [],
      };
    }

    // Resolve held plans so the modal can say "you're upgrading Essentials"
    // rather than showing a bare UUID.
    const currentPlans = await this.prisma.plan.findMany({
      where: { id: { in: company.selectedPlans } },
      select: {
        id: true,
        name: true,
        price: true,
        track: { select: { id: true, title: true } },
      },
    });

    return {
      email: user.email,
      hasCompany: true,
      canPayNow: true,
      companyName: company.name,
      subscriptionStatus: company.status,
      paymentVerified: company.paymentVerified,
      subscriptionType: company.subscriptionType,
      nextBilling: company.nextBilling,
      currentPlans: currentPlans.map((p) => ({
        id: p.id,
        name: p.name,
        price: p.price,
        trackId: p.track.id,
        trackTitle: p.track.title,
      })),
    };
  }

  async initializePayment(userId: string, dto: InitializePaymentDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    const mode = dto.mode ?? 'replace';
    const {
      plans,
      selectedBundle,
      pricing,
      cataloguePeriodSubtotal,
      bundleDiscount,
      discountAmount,
      amount,
    } = await this.priceSubscription(dto);
    const eligibleRecurring =
      dto.billingCycle === 'monthly' &&
      plans.length === 1 &&
      mode === 'replace' &&
      !selectedBundle &&
      !!plans[0].paystackMonthlyId;
    const autoRenew = eligibleRecurring && dto.autoRenew !== false;
    const planCode = autoRenew ? plans[0].paystackMonthlyId! : undefined;
    if (planCode) {
      const providerPlan = await paystackRequest<unknown>(
        `/plan/${encodeURIComponent(planCode)}`,
      );
      if (
        !isRecord(providerPlan) ||
        providerPlan.plan_code !== planCode ||
        providerPlan.amount !== Math.round(amount * 100) ||
        providerPlan.currency !== 'NGN' ||
        providerPlan.interval !== 'monthly'
      ) {
        throw new BadRequestException(
          'Recurring plan does not match the server-priced checkout',
        );
      }
    }
    const reference = `staxis-mobile-${randomUUID()}`;
    const checkout = {
      kind: 'staxis-mobile-subscription',
      reference,
      userId,
      selectedPlans: dto.selectedPlans,
      billingCycle: dto.billingCycle,
      amount,
      discountAmount,
      mode,
      ...(dto.bundleId ? { bundleId: dto.bundleId } : {}),
      autoRenew,
    };
    const signature = signCheckout(checkout);
    const origin = process.env.FRONTEND_URL?.split(',')[0]?.trim();
    const callbackUrl = origin
      ? new URL('/billing', origin).toString()
      : undefined;
    const initialized = await initializePaystack({
      email: user.email,
      amount: Math.round(amount * 100),
      currency: 'NGN',
      reference,
      ...(planCode ? { plan: planCode } : {}),
      ...(callbackUrl ? { callback_url: callbackUrl } : {}),
      metadata: JSON.stringify({ checkout, signature }),
    });
    const paymentCheckout = {
      authorizationUrl: assertCheckoutUrl(initialized.authorizationUrl),
      reference,
      amount,
      discountAmount,
      subtotal: cataloguePeriodSubtotal,
      bundleDiscount,
      cycleDiscount: pricing.discountAmount,
      // Return the server-priced checkout snapshot in the customer's selection
      // order. The mobile app can retain it while checkout is in progress.
      lineItems: dto.selectedPlans.map((planId) => {
        const plan = plans.find((item) => item.id === planId)!;
        return {
          planId,
          name: plan.name,
          trackTitle: plan.track?.title ?? '',
          monthlyAmount: plan.price,
          periodAmount: computePeriodAmount(plan.price, dto.billingCycle)
            .periodSubtotal,
        };
      }),
      billingCycle: dto.billingCycle,
      selectedPlans: dto.selectedPlans,
      mode,
      ...(dto.bundleId ? { bundleId: dto.bundleId } : {}),
      autoRenew,
      ...(callbackUrl ? { callbackUrl } : {}),
    };
    const snapshot: CheckoutSnapshot = {
      ...paymentCheckout,
      version: 1,
      ownerUserId: userId,
      payerEmail: user.email,
      createdAt: new Date().toISOString(),
    };
    let replacementReference: string | null = null;
    // Persist before returning the checkout URL. Initialization never grants
    // entitlement or marks onboarding complete.
    await this.prisma.$transaction(async (database) => {
      const currentUser = await database.user.findUnique({
        where: { id: userId },
      });
      if (!currentUser) throw new NotFoundException('User not found');
      let companyId = currentUser.companyId;
      if (!companyId) {
        const name =
          `${currentUser.firstName} ${currentUser.lastName}`.trim() ||
          currentUser.username;
        const company = await database.company.create({
          data: {
            name,
            slug: slugify(name, { lower: true, strict: true }),
            companyID: generateCompanyId(name),
            selectedPlans: [],
            amount: 0,
            paymentVerified: false,
            status: 'ACTIVE',
          },
        });
        // A simultaneous onboarding/checkout must not replace another company.
        const attached = await database.user.updateMany({
          where: { id: userId, companyId: null },
          data: { companyId: company.id },
        });
        if (attached.count !== 1) {
          throw new ConflictException('Account changed. Please try again');
        }
        companyId = company.id;
      }
      // Keep checkout creation ordered with settlements. The provider call is
      // already complete, so this short lock only protects the local snapshot.
      await database.$queryRaw`
        SELECT "id" FROM "Company" WHERE "id" = ${companyId} FOR UPDATE
      `;
      const paidPurchases = await database.transaction.findMany({
        where: {
          companyId,
          status: 'Paid',
          OR: [
            { type: 'subscription' },
            { type: 'one_time', description: { endsWith: 'Subscription' } },
          ],
        },
        select: { paystackRef: true, date: true, checkoutSnapshot: true },
      });
      const checkoutCreatedAt = Date.parse(snapshot.createdAt);
      const alreadyPaid = paidPurchases.find((payment) => {
        if (
          !payment.paystackRef ||
          readSettlementReview(payment.checkoutSnapshot)
        )
          return false;
        const paidSnapshot = readCheckoutSnapshot(payment.checkoutSnapshot);
        const paidCreatedAt = Date.parse(
          paidSnapshot?.createdAt ?? payment.date.toISOString(),
        );
        return (
          !!paidSnapshot &&
          Number.isFinite(paidCreatedAt) &&
          paidCreatedAt > checkoutCreatedAt &&
          sameCheckoutPurchase(snapshot, paidSnapshot)
        );
      });
      const replacedAt = alreadyPaid ? new Date() : null;
      replacementReference = alreadyPaid?.paystackRef ?? null;
      const storedSnapshot: CheckoutSnapshot = {
        ...snapshot,
        ...(alreadyPaid
          ? {
              replacement: {
                byReference: alreadyPaid.paystackRef!,
                at: replacedAt!.toISOString(),
              },
            }
          : {}),
      };
      const cycleLabel =
        dto.billingCycle === 'annually'
          ? 'Annual'
          : dto.billingCycle === 'quarterly'
            ? 'Quarterly'
            : 'Monthly';
      await database.transaction.create({
        data: {
          companyId,
          paystackRef: reference,
          amount,
          description: `${paymentCheckout.lineItems.map((item) => item.name).join(' + ')} — ${cycleLabel} Subscription`,
          status: alreadyPaid ? 'Replaced' : 'Pending',
          type: dto.billingCycle === 'monthly' ? 'subscription' : 'one_time',
          checkoutSnapshot: storedSnapshot as unknown as Prisma.InputJsonValue,
        },
      });
      if (autoRenew && planCode) {
        await database.billingAgreement.create({
          data: {
            companyId,
            ownerUserId: userId,
            checkoutReference: reference,
            description: `${paymentCheckout.lineItems.map((item) => item.name).join(' + ')} — Monthly Subscription`,
            amountMinor: BigInt(Math.round(amount * 100)),
            currency: 'NGN',
            planCode,
            checkoutSnapshot:
              storedSnapshot as unknown as Prisma.InputJsonValue,
            status: 'PENDING',
            autoRenew: true,
            ...(replacedAt
              ? {
                  cancelRequestedAt: replacedAt,
                  nextRetryAt: replacedAt,
                }
              : {}),
          },
        });
      }
    });
    if (replacementReference) {
      throw new ConflictException({
        code: 'CHECKOUT_CLOSED',
        message:
          'A matching payment has already been confirmed. Refresh billing to view your current subscription.',
      });
    }
    return { ...paymentCheckout, status: 'Pending', canResume: true };
  }

  /**
   * Server pricing for a subscription purchase. The single source for both the
   * card checkout and the bank-transfer proforma, so the two can never quote
   * different totals for the same selection.
   */
  async priceSubscription(dto: {
    selectedPlans: string[];
    billingCycle: 'monthly' | 'quarterly' | 'annually';
    bundleId?: string;
  }) {
    const plans = await this.prisma.plan.findMany({
      where: { id: { in: dto.selectedPlans }, isActive: true, isCustom: false },
      include: { track: { select: { title: true } } },
    });
    if (
      !plans.length ||
      plans.some((p) => !Number.isFinite(p.price) || p.price <= 0) ||
      plans.length !== dto.selectedPlans.length ||
      new Set(plans.map((p) => p.trackId)).size !== plans.length
    ) {
      throw new BadRequestException('Select one available plan per track');
    }
    const catalogueMonthlySubtotal = plans.reduce((sum, p) => sum + p.price, 0);
    let monthlySubtotal = catalogueMonthlySubtotal;
    let selectedBundle: { bundlePrice: number } | undefined;
    if (dto.bundleId) {
      const bundle = await this.prisma.bundle.findUnique({
        where: { id: dto.bundleId, isActive: true },
        include: { plans: true },
      });
      const memberIds = bundle?.plans.map((item) => item.planId) ?? [];
      if (
        !bundle ||
        !Number.isFinite(bundle.bundlePrice) ||
        bundle.bundlePrice <= 0 ||
        bundle.bundlePrice > catalogueMonthlySubtotal ||
        memberIds.length !== dto.selectedPlans.length ||
        !memberIds.every((id) => dto.selectedPlans.includes(id))
      ) {
        throw new BadRequestException('Bundle selection does not match');
      }
      selectedBundle = bundle;
      monthlySubtotal = bundle.bundlePrice;
    }
    const pricing = computePeriodAmount(monthlySubtotal, dto.billingCycle);
    const cataloguePeriodSubtotal = computePeriodAmount(
      catalogueMonthlySubtotal,
      dto.billingCycle,
    ).periodSubtotal;
    const bundleDiscount = selectedBundle
      ? cataloguePeriodSubtotal - pricing.periodSubtotal
      : plans.length >= 2
        ? Math.round(pricing.periodSubtotal * 0.075)
        : 0;
    const discountAmount = pricing.discountAmount + bundleDiscount;
    const amount = cataloguePeriodSubtotal - discountAmount;
    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !Number.isSafeInteger(Math.round(amount * 100))
    ) {
      throw new BadRequestException(
        'Selected plans cannot be purchased online',
      );
    }
    return {
      plans,
      selectedBundle,
      pricing,
      cataloguePeriodSubtotal,
      bundleDiscount,
      discountAmount,
      amount,
    };
  }

  /**
   * Fold newly purchased plans into the plans a company already holds, keeping
   * at most one plan per track — the same one-per-track rule the onboarding
   * picker enforces.
   *
   * Stale IDs in the existing selection (a plan deleted from the catalogue since
   * they subscribed) are dropped rather than carried forward, since they can no
   * longer be priced or delivered.
   */
  async mergePlanSelection(
    existingPlanIds: string[],
    incomingPlanIds: string[],
  ): Promise<string[]> {
    const rows = await this.prisma.plan.findMany({
      where: { id: { in: [...existingPlanIds, ...incomingPlanIds] } },
      select: { id: true, trackId: true },
    });

    const trackOf = new Map(rows.map((r) => [r.id, r.trackId]));
    const incoming = new Set(incomingPlanIds);
    // Tracks the purchase covers — an existing plan in one of these is upgraded.
    const claimedTracks = new Set(
      incomingPlanIds.map((id) => trackOf.get(id)).filter(Boolean),
    );

    const kept = existingPlanIds.filter((id) => {
      const track = trackOf.get(id);
      if (!track) return false; // no longer in the catalogue
      if (incoming.has(id)) return false; // re-listed below anyway
      return !claimedTracks.has(track); // displaced by the new plan
    });

    // Only keep incoming IDs that resolve to real plans.
    const valid = incomingPlanIds.filter((id) => trackOf.has(id));

    return [...kept, ...valid];
  }
}
