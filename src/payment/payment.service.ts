import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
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
import { NotificationType, RecipientType } from 'src/notification/enums/notification-type.enum';
import { computePeriodAmount } from 'src/utils/billing-cycle';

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

    // No company means onboarding never got past the company step, and
    // verifyPayment would reject the charge. The modal uses this to route them
    // through onboarding instead of opening a Paystack dialog that cannot settle.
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

  async verifyPayment(userId: string, dto: VerifyPaymentDto) {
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

    const body = (await res.json()) as any;

    if (!res.ok) {
      throw new BadRequestException(
        body?.message ?? 'Paystack verification failed',
      );
    }

    if (!body.status || body.data?.status !== 'success') {
      throw new BadRequestException(
        body?.message ?? 'Payment was not successful',
      );
    }

    const txData = body.data;

    // 2. Find user + company
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { company: true },
    });

    if (!user) throw new NotFoundException('User not found');

    let companyId = user.companyId;
    let company = user.company;

    // A guest who picked a plan before finishing onboarding has no company
    // yet — onboarding only creates one at the "Company info" step. Rather
    // than block payment on that, create a lightweight placeholder here so
    // the purchase is never lost waiting on unrelated business details.
    // `OnboardingService.createCompany` already has an "update if
    // `user.companyId` exists" branch, so filling in the real company later
    // just overwrites this placeholder.
    if (!companyId || !company) {
      const name = `${user.firstName} ${user.lastName}`.trim() || user.username;
      company = await this.prisma.company.create({
        data: {
          name,
          slug: slugify(name, { lower: true, strict: true }),
          companyID: generateCompanyId(name),
          amount: 0,
        },
      });
      companyId = company.id;
      await this.prisma.user.update({
        where: { id: userId },
        data: { companyId },
      });
    }

    // Prevent duplicate processing
    const existing = await this.prisma.transaction.findUnique({
      where: { paystackRef: dto.reference },
    });
    if (existing) {
      return { message: 'Payment already recorded', alreadyProcessed: true };
    }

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
            // The local `company`, not `user.company`: a first-time buyer's
            // company is created a few lines above, so `user.company` is still
            // null here. A placeholder starts with no plans, which makes merge
            // mode correctly collapse to just what they bought.
            company.selectedPlans,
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

    // 5. Update company subscription details
    await this.prisma.company.update({
      where: { id: companyId },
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

    // 6. Fire notifications (non-blocking)
    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.PAYMENT_SUCCESSFUL,
      title: 'Payment Successful',
      message: `Your payment of ₦${dto.amount.toLocaleString()} was confirmed. Subscription is now active.`,
      userId,
      companyId,
      recipientType: RecipientType.USER,
      metadata: { reference: dto.reference, amount: dto.amount, plans: planNames },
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

    await this.prisma.transaction.create({
      data: {
        amount: dto.amount,
        description,
        status: 'Paid',
        paystackRef: dto.reference,
        type: cycle === 'monthly' ? 'subscription' : 'one_time',
        companyId,
      },
    });

    // 7. Mark onboarding complete and fetch updated user for response
    const updatedUser = await this.prisma.user.update({
      where: { id: userId },
      data: { onboardingCompleted: true },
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

    return { message: 'Payment verified and subscription activated', user: updatedUser };
  }
}