import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { InitializePaymentDto } from 'src/payment/dto/initialize-payment.dto';
import slugify from 'slugify';
import { PrismaService } from 'src/prisma/prisma.service';
import { generateCompanyId } from 'src/utils/company.util';
import { VerifyPaymentDto } from './dto/verify-payment.dto';
import { MailService } from 'src/mail/mail.service';
import { InvoiceService } from 'src/invoice/invoice.service';
import { PaymentConfirmationEmail } from 'emails/payment-confirmation-email';
import { AdminPaymentNotificationEmail } from 'emails/admin-payment-notification-email';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NOTIFICATION_EVENTS } from 'src/notification/events/notification.events';
import {
  NotificationType,
  RecipientType,
} from 'src/notification/enums/notification-type.enum';
import { computePeriodAmount } from 'src/utils/billing-cycle';

interface PaystackVerification {
  status: boolean;
  message?: string;
  data?: {
    status: string;
    reference: string;
    currency: string;
    amount: number;
    customer?: { email?: string; customer_code?: string };
    subscription?: { subscription_code?: string };
    metadata?: { checkout?: Record<string, unknown>; signature?: unknown };
  };
}

@Injectable()
export class PaymentService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private invoiceService: InvoiceService,
    private eventEmitter: EventEmitter2,
  ) {}

  /**
   * Fold newly purchased plans into the plans a company already holds, keeping
   * at most one plan per track — the same one-per-track rule the onboarding
   * picker enforces.
   *
   * Stale IDs in the existing selection (a plan deleted from the catalogue since
   * they subscribed) are dropped rather than carried forward, since they can no
   * longer be priced or delivered.
   */
  private async mergePlanSelection(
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

  private signCheckout(metadata: Record<string, unknown>): string {
    const secret = process.env.PAYSTACK_SECRET_KEY;
    if (!secret)
      throw new ServiceUnavailableException('Payments are not configured');
    return createHmac('sha256', secret)
      .update(
        JSON.stringify(
          [
            'kind',
            'reference',
            'userId',
            'selectedPlans',
            'billingCycle',
            'amount',
            'discountAmount',
            'mode',
          ].map((key) => metadata[key]),
        ),
      )
      .digest('hex');
  }

  async initializePayment(userId: string, dto: InitializePaymentDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    const plans = await this.prisma.plan.findMany({
      where: { id: { in: dto.selectedPlans }, isActive: true, isCustom: false },
    });
    if (
      !plans.length ||
      plans.some((p) => !Number.isFinite(p.price) || p.price <= 0) ||
      plans.length !== dto.selectedPlans.length ||
      new Set(plans.map((p) => p.trackId)).size !== plans.length
    ) {
      throw new BadRequestException('Select one available plan per track');
    }
    const pricing = computePeriodAmount(
      plans.reduce((sum, p) => sum + p.price, 0),
      dto.billingCycle,
    );
    const bundleDiscount =
      plans.length >= 2 ? Math.round(pricing.periodSubtotal * 0.075) : 0;
    const discountAmount = pricing.discountAmount + bundleDiscount;
    const amount = pricing.periodSubtotal - discountAmount;
    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !Number.isSafeInteger(Math.round(amount * 100))
    ) {
      throw new BadRequestException(
        'Selected plans cannot be purchased online',
      );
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
      mode: 'replace' as const,
    };
    const signature = this.signCheckout(checkout);
    const origin = process.env.FRONTEND_URL?.split(',')[0]?.trim();
    const callbackUrl = origin
      ? new URL('/billing', origin).toString()
      : undefined;
    const response = await fetch(
      'https://api.paystack.co/transaction/initialize',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: user.email,
          amount: Math.round(amount * 100),
          currency: 'NGN',
          reference,
          ...(callbackUrl ? { callback_url: callbackUrl } : {}),
          metadata: JSON.stringify({ checkout, signature }),
        }),
      },
    );
    const body = (await response.json()) as {
      status?: boolean;
      data?: { authorization_url?: string; reference?: string };
    };
    if (
      !response.ok ||
      !body.status ||
      !body.data?.authorization_url ||
      body.data.reference !== reference
    ) {
      throw new BadRequestException(
        'Unable to initialize payment. Please try again',
      );
    }
    return {
      authorizationUrl: body.data.authorization_url,
      reference,
      amount,
      discountAmount,
      billingCycle: dto.billingCycle,
      selectedPlans: dto.selectedPlans,
      mode: 'replace' as const,
      callbackUrl,
    };
  }

  async verifyPayment(userId: string, dto: VerifyPaymentDto) {
    if (!process.env.PAYSTACK_SECRET_KEY) {
      throw new ServiceUnavailableException('Payments are not configured');
    }
    // 1. Verify transaction with Paystack
    const res = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(dto.reference)}`,
      {
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
          'Content-Type': 'application/json',
        },
      },
    );

    const body = (await res.json()) as PaystackVerification;

    if (!res.ok) {
      throw new BadRequestException(
        body?.message ?? 'Paystack verification failed',
      );
    }

    if (!body.status || body.data?.status !== 'success') {
      throw new BadRequestException({
        message: 'Payment has not completed successfully',
        code: 'PAYMENT_NOT_SUCCESSFUL',
        paymentStatus: body.data?.status ?? 'unknown',
      });
    }

    const txData = body.data;

    // 2. Find user + company
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { company: true },
    });

    if (!user) throw new NotFoundException('User not found');

    const existing = await this.prisma.transaction.findUnique({
      where: { paystackRef: dto.reference },
    });
    if (existing) {
      if (!user.companyId || existing.companyId !== user.companyId) {
        throw new BadRequestException(
          'Payment does not belong to this company',
        );
      }
      return { message: 'Payment already recorded', alreadyProcessed: true };
    }
    if (
      txData.reference !== dto.reference ||
      txData.currency !== 'NGN' ||
      typeof txData.amount !== 'number' ||
      !Number.isSafeInteger(txData.amount) ||
      txData.amount <= 0 ||
      txData.customer?.email?.toLowerCase() !== user.email.toLowerCase()
    ) {
      throw new BadRequestException(
        'Payment currency, amount or customer does not match',
      );
    }
    const metadata = txData.metadata;
    const initializedMobile =
      dto.reference.startsWith('staxis-mobile-') ||
      metadata?.checkout?.kind === 'staxis-mobile-subscription';
    if (initializedMobile) {
      const checkout = metadata?.checkout;
      const signature = metadata?.signature;
      if (
        !checkout ||
        typeof signature !== 'string' ||
        !/^[a-f0-9]{64}$/.test(signature) ||
        !timingSafeEqual(
          Buffer.from(signature, 'hex'),
          Buffer.from(this.signCheckout(checkout), 'hex'),
        ) ||
        checkout.userId !== userId ||
        checkout.reference !== dto.reference ||
        checkout.amount !== dto.amount ||
        checkout.discountAmount !== (dto.discountAmount ?? 0) ||
        checkout.billingCycle !== (dto.billingCycle ?? 'monthly') ||
        checkout.mode !== (dto.mode ?? 'replace') ||
        JSON.stringify(checkout.selectedPlans) !==
          JSON.stringify(dto.selectedPlans)
      ) {
        throw new BadRequestException(
          'Payment does not match the initialized checkout',
        );
      }
    }
    if (Math.round(dto.amount * 100) !== txData.amount) {
      throw new BadRequestException(
        'Payment amount does not match the amount charged',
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
      const bundles = await this.prisma.bundle.findMany({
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
    let companyId = user.companyId;
    let company = user.company;
    // 3. Calculate next billing date based on billing cycle
    const cycle = dto.billingCycle ?? 'monthly';
    const nextBilling = new Date();
    if (cycle === 'quarterly') {
      nextBilling.setDate(nextBilling.getDate() + 90);
    } else if (cycle === 'annually') {
      nextBilling.setFullYear(nextBilling.getFullYear() + 1);
    } else {
      nextBilling.setDate(nextBilling.getDate() + 30);
    }

    // 4. Work out the plan set this payment leaves the company on.
    //
    // 'merge' exists for the marketing checkout, where the customer only ever
    // saw one track. Sending their single purchase through the default
    // 'replace' path would silently cancel every other track they pay for.
    // Within a track the new plan still displaces the old one, so buying
    // Professional while on Essentials is an upgrade, not two IT plans.
    const effectivePlanIds =
      dto.mode === 'merge'
        ? await this.mergePlanSelection(
            // First-time buyers start with no existing plans; their company
            // placeholder is created atomically when this payment is recorded.
            company?.selectedPlans ?? [],
            dto.selectedPlans,
          )
        : dto.selectedPlans;

    // The invoice, the transaction, and the emails describe what this payment
    // BOUGHT — not everything the company ends up holding. In merge mode those
    // differ, and billing a customer for plans they already paid for last cycle
    // would be wrong on the document even though the charge itself was correct.
    const purchasedPlans = await this.prisma.plan.findMany({
      where: { id: { in: dto.selectedPlans } },
      select: { name: true, price: true },
    });
    const planNames = purchasedPlans.map((p) => p.name);

    // The company's recurring basis, by contrast, is the full post-merge set:
    // that is what renews next cycle and what the renewal reminder quotes.
    const effectivePlans = await this.prisma.plan.findMany({
      where: { id: { in: effectivePlanIds } },
      select: { name: true, price: true },
    });
    const effectivePlanNames = effectivePlans.map((p) => p.name);
    const recurringAmount = computePeriodAmount(
      effectivePlans.reduce((sum, p) => sum + p.price, 0),
      cycle,
    ).finalAmount;
    const cycleLabel =
      cycle === 'annually'
        ? 'Annual'
        : cycle === 'quarterly'
          ? 'Quarterly'
          : 'Monthly';
    const description = `${planNames.join(' + ')} — ${cycleLabel} Subscription`;

    let updatedUser: Record<string, unknown> | undefined;
    try {
      await this.prisma.$transaction(async (database) => {
        if (!company) {
          const name =
            `${user.firstName} ${user.lastName}`.trim() || user.username;
          company = await database.company.create({
            data: {
              name,
              slug: slugify(name, { lower: true, strict: true }),
              companyID: generateCompanyId(name),
              amount: 0,
            },
          });
        }
        companyId = company.id;
        await database.transaction.create({
          data: {
            amount: dto.amount,
            description,
            status: 'Paid',
            paystackRef: dto.reference,
            type: cycle === 'monthly' ? 'subscription' : 'one_time',
            companyId,
          },
        });
        // 5. Update company subscription details
        await database.company.update({
          where: { id: company.id },
          data: {
            status: 'ACTIVE',
            paymentVerified: true,
            nextBilling,
            gracePeriodEndsAt: null,
            subscriptionType: cycle,
            paystackCustomerCode: txData.customer?.customer_code ?? null,
            paystackSubCode: txData.subscription?.subscription_code ?? null,
            selectedPlans: effectivePlanIds,
            // In replace mode the charge IS the recurring amount. In merge mode the
            // charge covers only the new plan, so the recurring figure is recomputed
            // from the combined set.
            amount: dto.mode === 'merge' ? recurringAmount : dto.amount,
            ...(dto.discountAmount !== undefined
              ? { bundleDiscount: dto.discountAmount }
              : {}),
          },
        });

        updatedUser = await database.user.update({
          where: { id: userId },
          data: { companyId, onboardingCompleted: true },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            username: true,
            phoneNumber: true,
            image: true,
            dob: true,
            createdAt: true,
            city: true,
            address: true,
            state: true,
            country: true,
            gender: true,
            role: true,
            onboardingCompleted: true,
          },
        });
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        const recorded = await this.prisma.transaction.findUnique({
          where: { paystackRef: dto.reference },
        });
        const owner = await this.prisma.user.findUnique({
          where: { id: userId },
        });
        if (recorded && recorded.companyId === owner?.companyId) {
          return {
            message: 'Payment already recorded',
            alreadyProcessed: true,
          };
        }
      }
      throw error;
    }
    if (!company || !companyId)
      throw new BadRequestException('Payment could not be recorded');

    // 6. Fire notifications (non-blocking)
    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.PAYMENT_SUCCESSFUL,
      title: 'Payment Successful',
      message: `Your payment of ₦${dto.amount.toLocaleString()} was confirmed. Subscription is now active.`,
      userId,
      companyId,
      recipientType: RecipientType.USER,
      metadata: {
        reference: dto.reference,
        amount: dto.amount,
        plans: planNames,
      },
    });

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

    // 8. Generate invoice record + PDF, then send emails (non-blocking)
    const paidAt = new Date();
    const subtotal = dto.amount + (dto.discountAmount ?? 0);

    let invoicePdfBase64: string | undefined;
    let invoiceNumber = 0;
    try {
      const invoice = await this.invoiceService.createInvoiceRecord({
        companyId,
        planNames,
        subtotal,
        discount: dto.discountAmount ?? 0,
        total: dto.amount,
        billingCycle: cycle,
        paystackRef: dto.reference,
        nextBilling,
      });
      invoiceNumber = invoice.invoiceNumber;
      invoicePdfBase64 = await this.invoiceService.generatePdfBase64({
        invoiceNumber,
        companyName: company.name,
        companyAddress: company.address ?? null,
        companyEmail: user.email,
        planNames,
        planPrices: purchasedPlans.map((p) => ({
          name: p.name,
          price: p.price,
        })),
        subtotal,
        discount: dto.discountAmount ?? 0,
        total: dto.amount,
        billingCycle: cycle,
        paystackRef: dto.reference,
        paidAt,
        nextBilling,
      });
    } catch (err) {
      console.error('Invoice generation failed:', err);
    }

    try {
      await this.mail.sendMail({
        toEmail: user.email,
        toName: user.firstName,
        subject: `Your Staxis Subscription is Active | Payment Confirmed`,
        html: PaymentConfirmationEmail({
          firstName: user.firstName,
          companyName: company.name,
          planNames,
          amount: dto.amount,
          billingCycle: cycle,
          nextBilling,
          reference: dto.reference,
        }),
        ...(invoicePdfBase64
          ? {
              attachment: {
                filename: `Invoice-INV-${String(invoiceNumber).padStart(6, '0')}.pdf`,
                base64Content: invoicePdfBase64,
              },
            }
          : {}),
      });

      await this.mail.sendAdminMail({
        subject: `New Payment Received | ${company.name} (${cycleLabel})`,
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
        }),
      });
    } catch (error) {
      console.error('Payment email delivery failed:', error);
    }

    return {
      message: 'Payment verified and subscription activated',
      user: updatedUser,
    };
  }
}
