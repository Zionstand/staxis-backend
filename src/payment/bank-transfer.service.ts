import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { InvoiceService } from 'src/invoice/invoice.service';
import { BankTransferProformaEmail } from 'emails/bank-transfer-proforma-email';
import { computePeriodAmount } from 'src/utils/billing-cycle';
import { Prisma, Transaction } from 'generated/prisma/client';
import { isRecord, PaystackTransaction } from 'src/paystack/paystack-client';
import {
  CheckoutSnapshot,
  readCheckoutSnapshot,
} from 'src/payment/payment-snapshot.util';
import {
  AWAITING_TRANSFER,
  bankTransferDetails,
  BankTransferRecord,
  CANCELLED_TRANSFER,
  EXPIRED_TRANSFER,
  SUBSCRIPTION_PAYMENT,
  readBankTransfer,
  toKobo,
  TRANSFER_DUE_DAYS,
  TRANSFER_REFERENCE_PREFIX,
  transferCode,
} from 'src/payment/bank-transfer.util';
import { RequestBankTransferDto } from 'src/payment/dto/bank-transfer.dto';
import { PaymentCheckoutService } from 'src/payment/payment-checkout.service';
import { PaymentSettlementService } from 'src/payment/payment-settlement.service';
import { signCheckout, snapshotDto } from 'src/payment/payment-checkout.util';

/** Company and plan names are client-typed; escape them in admin HTML. */
const escapeAdminHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Bank transfer requests, proformas and staff confirmation. */
@Injectable()
export class BankTransferService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly checkout: PaymentCheckoutService,
    private readonly invoiceService: InvoiceService,
    private readonly mail: MailService,
    private readonly settlement: PaymentSettlementService,
  ) {}

  // ── Bank transfer ─────────────────────────────────────────────────────────

  /** What a client sees about one of their transfer requests. */
  publicTransfer(transaction: Transaction) {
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
    } = await this.checkout.priceSubscription(dto);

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
      signature: signCheckout(checkout),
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
      const outcome = await this.settlement.verifyBoundPayment(
        snapshot.ownerUserId,
        snapshotDto(reference, snapshot),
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
}
