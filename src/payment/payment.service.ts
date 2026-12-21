import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
import { BankTransferProformaEmail } from 'emails/bank-transfer-proforma-email';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NOTIFICATION_EVENTS } from 'src/notification/events/notification.events';
import { PORTAL_EVENTS } from 'src/portal/portal-events';
import {
  NotificationType,
  RecipientType,
} from 'src/notification/enums/notification-type.enum';
import {
  addBillingPeriod,
  computePeriodAmount,
  renewalStart,
} from 'src/utils/billing-cycle';
import { BillingAgreement, Prisma, Transaction } from 'generated/prisma/client';
import {
  assertCheckoutUrl,
  initializePaystack,
  isRecord,
  paystackRequest,
  PaystackTransaction,
  SubscriptionEventContext,
  verifyPaystack,
} from 'src/paystack/paystack-client';
import { processReceiptDeliveries } from 'src/paystack/receipt-delivery';
import type { PaymentReceiptDelivery } from 'generated/prisma/client';
import { ResolvePaymentDto } from 'src/payment/dto/resolve-payment.dto';
import {
  CheckoutSnapshot,
  publicTransaction,
  readCheckoutSnapshot,
  readSettlementReview,
  REVIEW_PAYMENT_MESSAGE,
  sameCheckoutPurchase,
  SettlementReview,
} from 'src/payment/payment-snapshot.util';
import {
  AWAITING_TRANSFER,
  bankTransferDetails,
  BankTransferRecord,
  CANCELLED_TRANSFER,
  EXPIRED_TRANSFER,
  SUBSCRIPTION_PAYMENT,
  readBankTransfer,
  SETTLEABLE_STATUSES,
  toKobo,
  TRANSFER_DUE_DAYS,
  TRANSFER_REFERENCE_PREFIX,
  transferCode,
} from 'src/payment/bank-transfer.util';
import { RequestBankTransferDto } from 'src/payment/dto/bank-transfer.dto';

type SubscriptionReceiptPayload = {
  companyId: string;
  companyName: string;
  companyAddress: string | null;
  companyEmail: string;
  firstName: string;
  planNames: string[];
  planPrices: { name: string; price: number }[];
  subtotal: number;
  discount: number;
  total: number;
  billingCycle: string;
  paystackRef: string;
  paidAt: string;
  invoiceNumber: number;
  nextBilling: string | null;
  requiresReview: boolean;
};

/** Company and plan names are client-typed; escape them in admin HTML. */
const escapeAdminHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

@Injectable()
export class PaymentService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private invoiceService: InvoiceService,
    private eventEmitter: EventEmitter2,
  ) {}

  async reconcileOwnedReference(userId: string, reference: string) {
    await this.ownedCheckout(userId, reference);
    return this.reconcileReference(reference);
  }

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

  private safeDate(value: unknown): Date | null {
    if (typeof value !== 'string') return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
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

  async retryReceiptDeliveries(): Promise<void> {
    await processReceiptDeliveries(this.prisma, ['subscription'], (job) =>
      this.deliverSubscriptionReceipt(job),
    );
  }

  private async repairPaidInvoice(
    transaction: Transaction,
    snapshot: CheckoutSnapshot,
  ) {
    const reference = transaction.paystackRef;
    if (!reference)
      throw new BadRequestException('Paid subscription has no reference');
    const [user, company, plans] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: snapshot.ownerUserId } }),
      this.prisma.company.findUnique({ where: { id: transaction.companyId } }),
      Promise.resolve(
        snapshot.lineItems.map((item) => ({
          name: item.name,
          price: item.monthlyAmount,
        })),
      ),
    ]);
    if (!user || !company)
      throw new ServiceUnavailableException('Payment repair is pending');
    const review = readSettlementReview(transaction.checkoutSnapshot);
    const cycle = snapshot.billingCycle;
    const discount = snapshot.discountAmount ?? 0;
    const subtotal = snapshot.subtotal ?? transaction.amount + discount;
    const paidAt = transaction.date ?? new Date();
    await this.prisma.$transaction(async (database) => {
      await database.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${transaction.companyId} FOR UPDATE`;
      const current = await database.invoice.findUnique({
        where: { paystackRef: reference },
      });
      const invoice =
        current ??
        (await database.invoice.create({
          data: {
            companyId: transaction.companyId,
            planNames: plans.map((plan) => plan.name),
            subtotal,
            discount,
            total: transaction.amount,
            billingCycle: cycle,
            paystackRef: reference,
            paidAt,
            nextBilling: review ? null : company.nextBilling,
          },
        }));
      const payload: SubscriptionReceiptPayload = {
        companyId: transaction.companyId,
        companyName: company.name,
        companyAddress: company.address ?? null,
        companyEmail: snapshot.payerEmail ?? user.email,
        firstName: user.firstName,
        planNames: plans.map((plan) => plan.name),
        planPrices: plans,
        subtotal,
        discount,
        total: transaction.amount,
        billingCycle: cycle,
        paystackRef: reference,
        paidAt: paidAt.toISOString(),
        invoiceNumber: invoice.invoiceNumber,
        nextBilling:
          review || !company.nextBilling
            ? null
            : company.nextBilling.toISOString(),
        requiresReview: !!review,
      };
      await database.paymentReceiptDelivery.upsert({
        where: { reference },
        create: {
          reference,
          kind: 'subscription',
          payload: payload,
        },
        update: {},
      });
    });
  }

  private async recordTransferredOwnerPayment(
    transaction: Transaction,
    snapshot: CheckoutSnapshot,
    payer: { email: string; firstName: string },
  ) {
    const reference = transaction.paystackRef;
    if (!reference)
      throw new BadRequestException('Paid subscription has no reference');
    const review: SettlementReview = {
      requiresReview: true,
      reviewReason: 'CHECKOUT_OWNER_COMPANY_CHANGED',
      reviewedAgainstReference: 'owner-company-changed',
      reviewDetectedAt: new Date().toISOString(),
    };
    const paidAt = new Date();
    const planNames = snapshot.lineItems.map((item) => item.name);
    const planPrices = snapshot.lineItems.map((item) => ({
      name: item.name,
      price: item.monthlyAmount,
    }));
    let invoiceNumber = 0;
    await this.prisma.$transaction(async (database) => {
      const settled = await database.transaction.updateMany({
        where: {
          id: transaction.id,
          companyId: transaction.companyId,
          status: {
            in: ['Pending', 'Hidden', 'Resolved', 'Failed', 'Replaced'],
          },
        },
        data: {
          status: 'Paid',
          date: paidAt,
          checkoutSnapshot: {
            ...snapshot,
            ...review,
          } as unknown as Prisma.InputJsonValue,
        },
      });
      if (settled.count !== 1)
        throw new ConflictException('Payment is already being recorded');
      const company = await database.company.findUnique({
        where: { id: transaction.companyId },
      });
      const invoice =
        (await database.invoice.findUnique({
          where: { paystackRef: reference },
        })) ??
        (await database.invoice.create({
          data: {
            companyId: transaction.companyId,
            planNames,
            subtotal: snapshot.subtotal,
            discount: snapshot.discountAmount,
            total: snapshot.amount,
            billingCycle: snapshot.billingCycle,
            paystackRef: reference,
            paidAt,
            nextBilling: null,
          },
        }));
      invoiceNumber = invoice.invoiceNumber;
      const payload: SubscriptionReceiptPayload = {
        companyId: transaction.companyId,
        companyName: company?.name ?? 'Staxis Customer',
        companyAddress: company?.address ?? null,
        companyEmail: payer.email,
        firstName: payer.firstName,
        planNames,
        planPrices,
        subtotal: snapshot.subtotal,
        discount: snapshot.discountAmount,
        total: snapshot.amount,
        billingCycle: snapshot.billingCycle,
        paystackRef: reference,
        paidAt: paidAt.toISOString(),
        invoiceNumber,
        nextBilling: null,
        requiresReview: true,
      };
      await database.paymentReceiptDelivery.upsert({
        where: { reference },
        create: {
          reference,
          kind: 'subscription',
          payload,
        },
        update: {},
      });
    });
    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.PAYMENT_SUCCESSFUL,
      title: 'Payment Received for Review',
      message: REVIEW_PAYMENT_MESSAGE,
      companyId: transaction.companyId,
      recipientType: RecipientType.USER,
      metadata: { reference, amount: snapshot.amount, requiresReview: true },
    });
    return {
      message: REVIEW_PAYMENT_MESSAGE,
      alreadyProcessed: false,
      requiresReview: true,
      invoiceNumber,
    };
  }

  private async deliverSubscriptionReceipt(job: PaymentReceiptDelivery) {
    if (!isRecord(job.payload)) throw new Error('invalid-receipt-payload');
    const payload = job.payload as unknown as SubscriptionReceiptPayload;
    const pdf = await this.invoiceService.generatePdfBase64({
      invoiceNumber: payload.invoiceNumber,
      companyName: payload.companyName,
      companyAddress: payload.companyAddress,
      companyEmail: payload.companyEmail,
      planNames: payload.planNames,
      planPrices: payload.planPrices,
      subtotal: payload.subtotal,
      discount: payload.discount,
      total: payload.total,
      billingCycle: payload.billingCycle,
      paystackRef: payload.paystackRef,
      paidAt: new Date(payload.paidAt),
      nextBilling: payload.nextBilling ? new Date(payload.nextBilling) : null,
      requiresReview: payload.requiresReview,
    });
    const delivered = await this.mail.sendMail({
      toEmail: payload.companyEmail,
      toName: payload.firstName,
      subject: payload.requiresReview
        ? 'Payment Received | Review Required'
        : 'Your Staxis Subscription is Active | Payment Confirmed',
      html: PaymentConfirmationEmail({
        firstName: payload.firstName,
        companyName: payload.companyName,
        planNames: payload.planNames,
        amount: payload.total,
        billingCycle: payload.billingCycle,
        nextBilling:
          payload.requiresReview || !payload.nextBilling
            ? null
            : new Date(payload.nextBilling),
        requiresReview: payload.requiresReview,
        reference: payload.paystackRef,
      }),
      ...(pdf
        ? {
            attachment: {
              filename: `Invoice-INV-${String(payload.invoiceNumber).padStart(6, '0')}.pdf`,
              base64Content: pdf,
            },
          }
        : {}),
    });
    if (!delivered) throw new Error('receipt-email-failed');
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

  /**
   * Server pricing for a subscription purchase. The single source for both the
   * card checkout and the bank-transfer proforma, so the two can never quote
   * different totals for the same selection.
   */
  private async priceSubscription(dto: {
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
    const signature = this.signCheckout(checkout);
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

  private async ownedCheckout(userId: string, reference: string) {
    const [user, transaction] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { companyId: true },
      }),
      this.prisma.transaction.findUnique({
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
    const { transaction, snapshot } = await this.ownedCheckout(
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
    const { transaction, snapshot } = await this.ownedCheckout(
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

  // ── Bank transfer ─────────────────────────────────────────────────────────

  /** What a client sees about one of their transfer requests. */
  private publicTransfer(transaction: Transaction) {
    const snapshot = readCheckoutSnapshot(transaction.checkoutSnapshot);
    const transfer = readBankTransfer(transaction.checkoutSnapshot);
    if (!snapshot || !transfer) return null;
    return {
      reference: transaction.paystackRef,
      code: transfer.code,
      status: transaction.status,
      amount: snapshot.amount,
      subtotal: snapshot.subtotal,
      discountAmount: snapshot.discountAmount,
      billingCycle: snapshot.billingCycle,
      lineItems: snapshot.lineItems,
      requestedAt: snapshot.createdAt,
      dueAt: transfer.dueAt,
      bank: bankTransferDetails(),
    };
  }

  /** Whether this deployment can take transfers; the UI hides the option if not. */
  bankTransferAvailability() {
    return { available: !!bankTransferDetails() };
  }

  /**
   * Price the selection exactly as a card checkout would, then park it as a
   * transfer request and send the client a proforma invoice.
   */
  async requestBankTransfer(userId: string, dto: RequestBankTransferDto) {
    const bank = bankTransferDetails();
    if (!bank) {
      throw new ServiceUnavailableException(
        'Bank transfer is not available right now. Please pay by card or contact support.',
      );
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { company: true },
    });
    if (!user) throw new NotFoundException('User not found');
    if (!user.companyId || !user.company) {
      throw new BadRequestException(
        'Add your organisation details before requesting an invoice',
      );
    }
    const {
      plans,
      pricing,
      cataloguePeriodSubtotal,
      bundleDiscount,
      discountAmount,
      amount,
    } = await this.priceSubscription(dto);

    // Asking twice for the same thing returns the open request, not a second
    // invoice the client might pay as well.
    const open = await this.prisma.transaction.findMany({
      where: {
        companyId: user.companyId,
        status: AWAITING_TRANSFER,
        checkoutSnapshot: { path: ['ownerUserId'], equals: userId },
      },
      orderBy: { date: 'desc' },
      take: 20,
    });
    const duplicate = open.find((row) => {
      const saved = readCheckoutSnapshot(row.checkoutSnapshot);
      return (
        !!saved &&
        saved.billingCycle === dto.billingCycle &&
        saved.bundleId === dto.bundleId &&
        toKobo(saved.amount) === toKobo(amount) &&
        JSON.stringify(saved.selectedPlans) ===
          JSON.stringify(dto.selectedPlans)
      );
    });
    if (duplicate) {
      const saved = readBankTransfer(duplicate.checkoutSnapshot);
      if (saved && Date.parse(saved.dueAt) > Date.now())
        return { ...this.publicTransfer(duplicate), reused: true };
      // Past due: close it and issue one with a new date. Staff can still
      // confirm the old code if that is what the client paid.
      await this.prisma.transaction.updateMany({
        where: { id: duplicate.id, status: AWAITING_TRANSFER },
        data: { status: EXPIRED_TRANSFER },
      });
    }

    const reference = `${TRANSFER_REFERENCE_PREFIX}${randomUUID()}`;
    const code = transferCode(reference);
    const createdAt = new Date();
    const dueAt = new Date(
      createdAt.getTime() + TRANSFER_DUE_DAYS * 24 * 60 * 60 * 1000,
    );
    // The same signed checkout shape as a card payment, so settlement checks
    // the selection, total and owner with the same code.
    const checkout = {
      kind: 'staxis-mobile-subscription',
      reference,
      userId,
      selectedPlans: dto.selectedPlans,
      billingCycle: dto.billingCycle,
      amount,
      discountAmount,
      mode: 'replace',
      ...(dto.bundleId ? { bundleId: dto.bundleId } : {}),
      autoRenew: false,
    };
    const lineItems = dto.selectedPlans.map((planId) => {
      const plan = plans.find((item) => item.id === planId)!;
      return {
        planId,
        name: plan.name,
        trackTitle: plan.track?.title ?? '',
        monthlyAmount: plan.price,
        periodAmount: computePeriodAmount(plan.price, dto.billingCycle)
          .periodSubtotal,
      };
    });
    const bankTransfer: BankTransferRecord = {
      code,
      dueAt: dueAt.toISOString(),
      checkout,
      signature: this.signCheckout(checkout),
    };
    const snapshot: CheckoutSnapshot & { bankTransfer: BankTransferRecord } = {
      version: 1,
      ownerUserId: userId,
      createdAt: createdAt.toISOString(),
      authorizationUrl: '',
      reference,
      amount,
      discountAmount,
      subtotal: cataloguePeriodSubtotal,
      bundleDiscount,
      cycleDiscount: pricing.discountAmount,
      lineItems,
      billingCycle: dto.billingCycle,
      selectedPlans: dto.selectedPlans,
      mode: 'replace',
      ...(dto.bundleId ? { bundleId: dto.bundleId } : {}),
      autoRenew: false,
      payerEmail: user.email,
      bankTransfer,
    };
    const cycleLabel =
      dto.billingCycle === 'annually'
        ? 'Annual'
        : dto.billingCycle === 'quarterly'
          ? 'Quarterly'
          : 'Monthly';
    const transaction = await this.prisma.transaction.create({
      data: {
        companyId: user.companyId,
        paystackRef: reference,
        amount,
        // Keep the "Subscription" suffix: billing rules use it to tell
        // subscription receipts from on-demand ones.
        description: `${lineItems.map((item) => item.name).join(' + ')} — ${cycleLabel} Subscription`,
        status: AWAITING_TRANSFER,
        type: dto.billingCycle === 'monthly' ? 'subscription' : 'one_time',
        checkoutSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        date: createdAt,
      },
    });

    // Emails are best effort: the request and its PDF stay available in Billing.
    try {
      const pdf = await this.invoiceService.generateProformaPdf({
        code,
        reference,
        companyName: user.company.name,
        companyAddress: user.company.address,
        companyEmail: user.email,
        lines: lineItems.map((item) => ({
          name: item.name,
          amount: item.periodAmount,
        })),
        subtotal: cataloguePeriodSubtotal,
        discount: discountAmount,
        total: amount,
        billingCycle: dto.billingCycle,
        issuedAt: createdAt,
        dueAt,
        bank,
      });
      await this.mail.sendMail({
        toEmail: user.email,
        toName: user.firstName,
        subject: `Proforma invoice ${code} | Staxis`,
        html: BankTransferProformaEmail({
          firstName: user.firstName,
          code,
          lines: lineItems.map((item) => ({
            name: item.name,
            amount: item.periodAmount,
          })),
          total: amount,
          billingCycle: cycleLabel.toLowerCase(),
          dueAt,
          ...bank,
        }),
        attachment: {
          filename: `Proforma-${code}.pdf`,
          base64Content: pdf.toString('base64'),
        },
      });
      await this.mail.sendAdminMail({
        subject: `Bank transfer requested | ${user.company.name} (${code})`,
        html: `<p>${escapeAdminHtml(user.company.name)} asked to pay ₦${amount.toLocaleString('en-NG')} by bank transfer for ${escapeAdminHtml(lineItems.map((item) => item.name).join(', '))} (${cycleLabel}).</p><p>Narration code: <strong>${code}</strong>. When the money arrives, confirm it in Admin, Payments.</p>`,
      });
    } catch (error) {
      console.error('Proforma email delivery failed:', error);
    }
    return { ...this.publicTransfer(transaction), reused: false };
  }

  async getBankTransfers(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    if (!user?.companyId) return { transfers: [], welcome: null };
    const [rows, paid] = await Promise.all([
      this.prisma.transaction.findMany({
        where: {
          companyId: user.companyId,
          status: AWAITING_TRANSFER,
          checkoutSnapshot: { path: ['ownerUserId'], equals: userId },
        },
        orderBy: { date: 'desc' },
        take: 20,
      }),
      this.prisma.transaction.findMany({
        where: {
          companyId: user.companyId,
          status: 'Paid',
          ...SUBSCRIPTION_PAYMENT,
        },
        orderBy: { date: 'desc' },
        take: 2,
      }),
    ]);
    // A card payer sees the welcome steps on returning from checkout. A
    // transfer is confirmed while the client is away, so say when their first
    // ever subscription payment was a recent transfer.
    const first = paid.length === 1 ? paid[0] : null;
    const firstSnapshot = readCheckoutSnapshot(first?.checkoutSnapshot);
    const welcome =
      first?.paystackRef?.startsWith(TRANSFER_REFERENCE_PREFIX) &&
      firstSnapshot?.ownerUserId === userId &&
      Date.now() - first.date.getTime() < 30 * 24 * 60 * 60 * 1000
        ? { reference: first.paystackRef }
        : null;
    return {
      transfers: rows
        .map((row) => this.publicTransfer(row))
        .filter((row) => row !== null),
      welcome,
    };
  }

  private async ownedTransfer(userId: string, reference: string) {
    if (!reference.startsWith(TRANSFER_REFERENCE_PREFIX))
      throw new NotFoundException('Invoice not found');
    const transaction = await this.prisma.transaction.findUnique({
      where: { paystackRef: reference },
      include: { company: true },
    });
    const snapshot = readCheckoutSnapshot(transaction?.checkoutSnapshot);
    const transfer = readBankTransfer(transaction?.checkoutSnapshot);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true, email: true },
    });
    if (
      !transaction ||
      !snapshot ||
      !transfer ||
      snapshot.ownerUserId !== userId ||
      transaction.companyId !== user?.companyId
    ) {
      throw new NotFoundException('Invoice not found');
    }
    return { transaction, snapshot, transfer };
  }

  async getProformaPdf(userId: string, reference: string) {
    const { transaction, snapshot, transfer } = await this.ownedTransfer(
      userId,
      reference,
    );
    if (transaction.status !== AWAITING_TRANSFER)
      throw new ConflictException('This invoice is no longer awaiting payment');
    const bank = bankTransferDetails();
    if (!bank)
      throw new ServiceUnavailableException(
        'Bank transfer is not available right now',
      );
    const pdf = await this.invoiceService.generateProformaPdf({
      code: transfer.code,
      reference,
      companyName: transaction.company.name,
      companyAddress: transaction.company.address,
      companyEmail: snapshot.payerEmail ?? '',
      lines: snapshot.lineItems.map((item) => ({
        name: item.name,
        amount: item.periodAmount,
      })),
      subtotal: snapshot.subtotal,
      discount: snapshot.discountAmount,
      total: snapshot.amount,
      billingCycle: snapshot.billingCycle,
      issuedAt: new Date(snapshot.createdAt),
      dueAt: new Date(transfer.dueAt),
      bank,
    });
    return { filename: `Proforma-${transfer.code}.pdf`, pdf };
  }

  /** A client withdraws their own request, e.g. to pay by card instead. */
  async cancelOwnBankTransfer(userId: string, reference: string) {
    const { transaction } = await this.ownedTransfer(userId, reference);
    return this.closeTransfer(transaction, userId, 'Cancelled by client');
  }

  /** Staff close a request that will not be paid. */
  async cancelBankTransfer(actorId: string, reference: string, note?: string) {
    const transaction = await this.prisma.transaction.findUnique({
      where: { paystackRef: reference },
    });
    if (!transaction || !readBankTransfer(transaction.checkoutSnapshot))
      throw new NotFoundException('Transfer request not found');
    const result = await this.closeTransfer(
      transaction,
      actorId,
      note || 'Cancelled by staff',
    );
    await this.prisma.paymentReviewAction.create({
      data: {
        reference,
        actorId,
        action: 'CANCEL_TRANSFER',
        note: note || null,
        result: 'CANCELLED',
      },
    });
    return result;
  }

  private async closeTransfer(
    transaction: Transaction,
    actorId: string,
    note: string,
  ) {
    const snapshot = transaction.checkoutSnapshot as Record<string, unknown>;
    const transfer = readBankTransfer(snapshot)!;
    const closed = await this.prisma.transaction.updateMany({
      where: {
        id: transaction.id,
        status: { in: [AWAITING_TRANSFER, EXPIRED_TRANSFER] },
      },
      data: {
        status: CANCELLED_TRANSFER,
        checkoutSnapshot: {
          ...snapshot,
          bankTransfer: {
            ...transfer,
            cancelledAt: new Date().toISOString(),
            cancelledBy: actorId,
            cancelNote: note,
          },
        } as Prisma.InputJsonValue,
      },
    });
    if (closed.count !== 1)
      throw new ConflictException('This invoice is no longer awaiting payment');
    return { message: 'Invoice cancelled' };
  }

  /**
   * Staff confirm the transfer arrived. The amount must match to the kobo.
   * Settlement then runs exactly as for a verified card payment: same plan
   * activation, numbered invoice, receipt email and portal provisioning.
   */
  async confirmBankTransfer(
    actorId: string,
    reference: string,
    amountReceived: number,
    note: string,
  ) {
    if (!reference.startsWith(TRANSFER_REFERENCE_PREFIX))
      throw new NotFoundException('Transfer request not found');
    const transaction = await this.prisma.transaction.findUnique({
      where: { paystackRef: reference },
    });
    const snapshot = readCheckoutSnapshot(transaction?.checkoutSnapshot);
    const transfer = readBankTransfer(transaction?.checkoutSnapshot);
    if (!transaction || !snapshot || !transfer)
      throw new NotFoundException('Transfer request not found');
    if (![AWAITING_TRANSFER, EXPIRED_TRANSFER].includes(transaction.status))
      throw new ConflictException(
        `This transfer is ${transaction.status}, not awaiting payment`,
      );
    if (toKobo(amountReceived) !== toKobo(snapshot.amount)) {
      throw new BadRequestException(
        `Amount received (₦${amountReceived.toLocaleString('en-NG')}) does not match the invoice total (₦${snapshot.amount.toLocaleString('en-NG')}). Contact the client before confirming.`,
      );
    }
    const audit = await this.prisma.paymentReviewAction.create({
      data: {
        reference,
        actorId,
        action: 'CONFIRM_TRANSFER',
        note,
        result: 'REQUESTED',
      },
    });
    const evidence: PaystackTransaction = {
      status: 'success',
      reference,
      amount: toKobo(snapshot.amount),
      currency: 'NGN',
      created_at: snapshot.createdAt,
      paid_at: new Date().toISOString(),
      customer: { email: snapshot.payerEmail },
      metadata: { checkout: transfer.checkout, signature: transfer.signature },
    };
    try {
      const outcome = await this.verifyBoundPayment(
        snapshot.ownerUserId,
        this.snapshotDto(reference, snapshot),
        true,
        evidence,
      );
      await this.prisma.paymentReviewAction.update({
        where: { id: audit.id },
        data: {
          result:
            isRecord(outcome) && outcome.requiresReview ? 'REVIEW' : 'SETTLED',
        },
      });
      return outcome;
    } catch (error) {
      await this.prisma.paymentReviewAction.update({
        where: { id: audit.id },
        data: { result: 'FAILED' },
      });
      throw error;
    }
  }

  private snapshotDto(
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
      const settlement = await this.verifyBoundPayment(
        agreement.ownerUserId,
        this.snapshotDto(event.reference, snapshot),
        true,
      );
      const nextPaymentAt = this.safeDate(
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
            lastPaidAt: this.safeDate(verified.paid_at) ?? new Date(),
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
    const periodStart = this.safeDate(event.periodStart);
    const periodEnd = this.safeDate(event.periodEnd);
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
    return this.settleRecurringPayment(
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

  private async settleRecurringPayment(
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
    const paidAt = this.safeDate(txData.paid_at) ?? new Date();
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

  async verifyPayment(userId: string, dto: VerifyPaymentDto) {
    const { snapshot } = await this.ownedCheckout(userId, dto.reference);
    return this.verifyBoundPayment(
      userId,
      this.snapshotDto(dto.reference, snapshot),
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
      await this.repairPaidInvoice(existing, snapshot);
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
      this.snapshotDto(reference, snapshot),
      true,
    );
  }

  private async verifyBoundPayment(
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
          await this.repairPaidInvoice(existing, savedCheckout);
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
      const checkout = metadataCheckout;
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
        checkout.bundleId !== savedCheckout?.bundleId ||
        checkout.autoRenew !== savedCheckout?.autoRenew ||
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
      return this.recordTransferredOwnerPayment(existing, savedCheckout, user);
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
    // 3. The next billing date is recomputed under the company row lock below,
    // where the days left on the current period are known.
    const cycle = dto.billingCycle ?? 'monthly';
    let nextBilling = addBillingPeriod(new Date(), cycle);

    // 4. Work out the plan set this payment leaves the company on.
    //
    // 'merge' exists for the marketing checkout, where the customer only ever
    // saw one track. Sending their single purchase through the default
    // 'replace' path would silently cancel every other track they pay for.
    // Within a track the new plan still displaces the old one, so buying
    // Professional while on Essentials is an upgrade, not two IT plans.
    let effectivePlanIds =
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
    const purchasedPlans = savedCheckout
      ? savedCheckout.lineItems.map((item) => ({
          name: item.name,
          price: item.monthlyAmount,
        }))
      : await this.prisma.plan.findMany({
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
    let effectivePlanNames = effectivePlans.map((p) => p.name);
    let recurringAmount = computePeriodAmount(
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
    let settlementReview: SettlementReview | null = null;
    // True when this payment is the one that first verifies the company (read under its row lock).
    let firstPayment = false as boolean;
    let invoiceNumber = 0;
    const paidAt = new Date();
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
        // Serialize all references for a company before reading its Paid ledger.
        // A per-reference CAS alone cannot prevent an older concurrent checkout
        // from replacing the plans activated by a newer one.
        await database.$queryRaw`
          SELECT "id" FROM "Company" WHERE "id" = ${companyId} FOR UPDATE
        `;
        const currentCompany = await database.company.findUnique({
          where: { id: companyId },
        });
        if (!currentCompany) throw new NotFoundException('Company not found');
        company = currentCompany;
        firstPayment = !currentCompany.paymentVerified;
        nextBilling = addBillingPeriod(
          renewalStart(currentCompany, dto.selectedPlans, paidAt),
          cycle,
        );
        if (dto.mode === 'merge') {
          effectivePlanIds = await this.mergePlanSelection(
            currentCompany.selectedPlans,
            dto.selectedPlans,
          );
          const lockedPlans = await database.plan.findMany({
            where: { id: { in: effectivePlanIds } },
            select: { name: true, price: true },
          });
          effectivePlanNames = lockedPlans.map((plan) => plan.name);
          recurringAmount = computePeriodAmount(
            lockedPlans.reduce((sum, plan) => sum + plan.price, 0),
            cycle,
          ).finalAmount;
        }
        const confirmedPayments = await database.transaction.findMany({
          where: {
            companyId,
            status: 'Paid',
            // On-demand services also use one_time, but cannot activate or
            // supersede a subscription. Annual/quarterly subscription receipts
            // use the stable Subscription description suffix.
            OR: [
              { type: 'subscription' },
              { type: 'one_time', description: { endsWith: 'Subscription' } },
            ],
            paystackRef: { not: dto.reference },
          },
          select: { paystackRef: true, date: true, checkoutSnapshot: true },
          orderBy: { date: 'desc' },
        });
        const incomingTime = Date.parse(
          savedCheckout?.createdAt ?? txData.created_at ?? '',
        );
        const incomingCreatedAt = Number.isFinite(incomingTime)
          ? incomingTime
          : (existing?.date ?? new Date()).getTime();
        const newerPayment = confirmedPayments.find((payment) => {
          if (!payment.paystackRef) return false;
          if (readSettlementReview(payment.checkoutSnapshot)) return false;
          const priorSnapshot = readCheckoutSnapshot(payment.checkoutSnapshot);
          const storedTime = Date.parse(priorSnapshot?.createdAt ?? '');
          const priorCreatedAt = Number.isFinite(storedTime)
            ? storedTime
            : payment.date.getTime();
          // Preserve the already-confirmed subscription when millisecond times
          // tie, rather than guessing which selection should replace it.
          return priorCreatedAt >= incomingCreatedAt;
        });
        if (newerPayment?.paystackRef) {
          settlementReview = {
            requiresReview: true,
            reviewReason: 'OLDER_CHECKOUT_AFTER_NEWER_PAYMENT',
            reviewedAgainstReference: newerPayment.paystackRef,
            reviewDetectedAt: new Date().toISOString(),
          };
        }
        // Cancelling future renewal does not cancel this successfully paid period.
        const settledTransaction = {
          amount: dto.amount,
          description,
          status: 'Paid',
          paystackRef: dto.reference,
          type: cycle === 'monthly' ? 'subscription' : 'one_time',
          companyId,
        };
        if (existing) {
          const settled = await database.transaction.updateMany({
            where: {
              id: existing.id,
              companyId,
              status: { in: settleableStatuses },
            },
            data: { ...settledTransaction, date: new Date() },
          });
          // The conditional update gives exactly one verifier the right to
          // activate entitlement and emit payment side effects.
          if (settled.count !== 1) {
            throw new ConflictException('Payment is already being recorded');
          }
        } else {
          await database.transaction.create({ data: settledTransaction });
        }
        if (settlementReview) {
          // CAS now holds the payment row lock. Read its latest snapshot so an
          // administrator's simultaneous closure note is preserved as well.
          const settled = await database.transaction.findUnique({
            where: { paystackRef: dto.reference },
          });
          const latestSnapshot = readCheckoutSnapshot(
            settled?.checkoutSnapshot,
          );
          const marked = await database.transaction.updateMany({
            where: { paystackRef: dto.reference, status: 'Paid' },
            data: {
              checkoutSnapshot: {
                ...(latestSnapshot ??
                  savedCheckout ?? {
                    version: 0,
                    ownerUserId: userId,
                    createdAt: new Date(incomingCreatedAt).toISOString(),
                  }),
                ...settlementReview,
              } as Prisma.InputJsonValue,
            },
          });
          if (marked.count !== 1) {
            throw new ConflictException('Payment review could not be recorded');
          }
        }
        if (!settlementReview && savedCheckout) {
          const pendingCheckouts = await database.transaction.findMany({
            where: {
              companyId,
              paystackRef: { not: dto.reference },
              status: { in: ['Pending', 'Hidden', 'Failed'] },
            },
            select: {
              id: true,
              status: true,
              paystackRef: true,
              date: true,
              checkoutSnapshot: true,
            },
          });
          const replacedAt = new Date().toISOString();
          for (const pending of pendingCheckouts) {
            if (!pending.paystackRef) continue;
            const pendingSnapshot = readCheckoutSnapshot(
              pending.checkoutSnapshot,
            );
            if (
              !pendingSnapshot ||
              pendingSnapshot.resolution ||
              readSettlementReview(pending.checkoutSnapshot)
            ) {
              continue;
            }
            const pendingTime = Date.parse(pendingSnapshot.createdAt);
            if (
              !Number.isFinite(pendingTime) ||
              pendingTime >= incomingCreatedAt ||
              !sameCheckoutPurchase(savedCheckout, pendingSnapshot)
            ) {
              continue;
            }
            const replaced = await database.transaction.updateMany({
              where: { id: pending.id, status: pending.status },
              data: {
                status: 'Replaced',
                checkoutSnapshot: {
                  ...pendingSnapshot,
                  replacement: {
                    byReference: dto.reference,
                    at: replacedAt,
                  },
                } as unknown as Prisma.InputJsonValue,
              },
            });
            if (replaced.count === 1) {
              // A checkout can create a local recurring agreement before the
              // customer pays. Record cancellation intent so a late binding
              // cannot leave this duplicate renewing. Active agreements stay
              // untouched.
              await database.billingAgreement.updateMany({
                where: {
                  checkoutReference: pending.paystackRef,
                  status: 'PENDING',
                  subscriptionCode: null,
                },
                data: {
                  cancelRequestedAt: new Date(replacedAt),
                  nextRetryAt: new Date(replacedAt),
                },
              });
            }
          }
        }
        const invoice =
          (await database.invoice.findUnique({
            where: { paystackRef: dto.reference },
          })) ??
          (await database.invoice.create({
            data: {
              companyId,
              planNames,
              subtotal: dto.amount + (dto.discountAmount ?? 0),
              discount: dto.discountAmount ?? 0,
              total: dto.amount,
              billingCycle: cycle,
              paystackRef: dto.reference,
              paidAt,
              nextBilling: settlementReview ? null : nextBilling,
            },
          }));
        invoiceNumber = invoice.invoiceNumber;
        const receiptPayload: SubscriptionReceiptPayload = {
          companyId,
          companyName: company.name,
          companyAddress: company.address ?? null,
          companyEmail: user.email,
          firstName: user.firstName,
          planNames,
          planPrices: purchasedPlans.map((p) => ({
            name: p.name,
            price: p.price,
          })),
          subtotal: dto.amount + (dto.discountAmount ?? 0),
          discount: dto.discountAmount ?? 0,
          total: dto.amount,
          billingCycle: cycle,
          paystackRef: dto.reference,
          paidAt: paidAt.toISOString(),
          invoiceNumber,
          nextBilling: settlementReview ? null : nextBilling.toISOString(),
          requiresReview: !!settlementReview,
        };
        await database.paymentReceiptDelivery.upsert({
          where: { reference: dto.reference },
          create: {
            reference: dto.reference,
            kind: 'subscription',
            payload: receiptPayload,
          },
          update: {},
        });
        if (settlementReview) {
          // This is a real payment, not a replacement activation. Keep the newer
          // plans, billing dates, amount and onboarding state exactly as they are.
          return;
        }
        // 5. Update company subscription details
        // Retain control of an existing provider agreement before replacing the
        // current pointer. This records cancellation identity, not old payments.
        if (company.paystackSubCode) {
          const oldMinor = Math.round((company.amount ?? 0) * 100);
          await database.billingAgreement.upsert({
            where: { subscriptionCode: company.paystackSubCode },
            update: {},
            create: {
              companyId: company.id,
              ownerUserId: userId,
              checkoutReference: `legacy-cancel-${company.id}-${company.paystackSubCode}`,
              description: 'Previous monthly subscription',
              amountMinor: BigInt(
                Number.isSafeInteger(oldMinor) && oldMinor >= 0 ? oldMinor : 0,
              ),
              currency: 'NGN',
              planCode: 'legacy-pending-validation',
              subscriptionCode: company.paystackSubCode,
              customerCode: company.paystackCustomerCode,
              checkoutSnapshot: { version: 0, legacyCancellationOnly: true },
              status: 'ACTIVE',
              autoRenew: true,
              paidThrough: company.nextBilling,
              nextPaymentAt: company.nextBilling,
            },
          });
        }
        await database.company.update({
          where: { id: company.id },
          data: {
            status: 'ACTIVE',
            paymentVerified: true,
            nextBilling,
            gracePeriodEndsAt: null,
            subscriptionType: cycle,
            // A transfer has no Paystack customer; keep any earlier card binding.
            paystackCustomerCode: transferEvidence
              ? company.paystackCustomerCode
              : (txData.customer?.customer_code ?? null),
            // Only the authenticated invoice association can establish the new binding.
            paystackSubCode: null,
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
      if (
        (error as { code?: string }).code === 'P2002' ||
        error instanceof ConflictException
      ) {
        const recorded = await this.prisma.transaction.findUnique({
          where: { paystackRef: dto.reference },
        });
        const owner = await this.prisma.user.findUnique({
          where: { id: userId },
        });
        const recordedSnapshot = readCheckoutSnapshot(
          recorded?.checkoutSnapshot,
        );
        if (
          recorded?.status === 'Paid' &&
          recorded.companyId === owner?.companyId &&
          (!recordedSnapshot || recordedSnapshot.ownerUserId === userId)
        ) {
          if (recordedSnapshot)
            await this.repairPaidInvoice(recorded, recordedSnapshot);
          const review = readSettlementReview(recorded.checkoutSnapshot);
          return {
            message: review
              ? REVIEW_PAYMENT_MESSAGE
              : 'Payment already recorded',
            alreadyProcessed: true,
            requiresReview: !!review,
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
}
