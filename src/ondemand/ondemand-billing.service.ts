import { Injectable, Logger } from '@nestjs/common';
import { primaryFrontendUrl } from 'src/utils/frontend-url';
import slugify from 'slugify';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { InvoiceService } from 'src/invoice/invoice.service';
import { InvoiceStatus } from 'generated/prisma/enums';
import { ServiceInvoiceEmail } from 'emails/service-invoice-email';
import { ServiceReceiptEmail } from 'emails/service-receipt-email';

/** Contact details for whoever is paying — a guest lead or an existing account. */
export interface BillingContact {
  name?: string | null;
  email: string;
  phone?: string | null;
  companyName?: string | null;
}

export interface BilledLine {
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

/**
 * Money-side concerns for On-Demand: Paystack verification, provisioning an
 * account for guest buyers, issuing invoices, and recording the transaction.
 *
 * Split out of OndemandService so the lifecycle logic there stays readable.
 * Everything here is company-scoped, because Invoice and Transaction both
 * require a companyId — which is why provisionAccount() runs before any
 * financial record is written, for guests and half-onboarded users alike.
 */
@Injectable()
export class OndemandBillingService {
  private readonly logger = new Logger(OndemandBillingService.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private invoice: InvoiceService,
  ) {}

  // ─── Account provisioning ──────────────────────────────────────────────────

  /**
   * Guarantee a Company exists for the payer, creating the User too if this is
   * a first-time guest. Idempotent: an existing email reuses that account, and
   * an account that already has a company keeps it.
   *
   * Returns the ids plus whether a brand-new account was created, so callers
   * can tailor the email they send.
   */
  async provisionAccount(contact: BillingContact) {
    const email = contact.email.trim().toLowerCase();

    let user = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, companyId: true, firstName: true, email: true },
    });
    const isNewAccount = !user;

    if (!user) {
      const [firstName, ...rest] = (contact.name ?? '').trim().split(/\s+/);
      user = await this.prisma.user.create({
        data: {
          email,
          firstName: firstName || email.split('@')[0],
          lastName: rest.join(' ') || '—',
          phoneNumber: contact.phone ?? undefined,
          username: await this.uniqueUsername(
            `${firstName || email.split('@')[0]} ${rest.join(' ')}`,
          ),
          // No password: the buyer sets one via "Forgot password" on first login.
          role: 'CLIENT',
        },
        select: { id: true, companyId: true, firstName: true, email: true },
      });
    }

    const userId = user.id;
    return this.prisma.$transaction(async (database) => {
      // Separate from financial settlement: concurrent guest attempts must not
      // create competing companies and re-parent the same payer account.
      await database.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const current = await database.user.findUnique({
        where: { id: userId },
        select: { id: true, companyId: true, firstName: true, email: true },
      });
      if (!current) throw new Error('Payer account is no longer available');
      if (current.companyId)
        return {
          userId,
          companyId: current.companyId,
          user: current,
          isNewAccount,
        };
      const companyName =
        contact.companyName?.trim() || contact.name?.trim() || email;
      const company = await database.company.create({
        data: {
          name: companyName,
          slug: slugify(companyName, { lower: true, strict: true }) || 'client',
          companyID: this.generateCompanyId(companyName),
          companyPhone: contact.phone ?? undefined,
          amount: 0,
        },
        select: { id: true },
      });
      const attached = await database.user.updateMany({
        where: { id: userId, companyId: null },
        data: { companyId: company.id },
      });
      if (attached.count !== 1)
        throw new Error('Payer account changed during provisioning');
      return { userId, companyId: company.id, user: current, isNewAccount };
    });
  }

  private async uniqueUsername(name: string): Promise<string> {
    const base =
      slugify(name.trim(), { lower: true, strict: true }) || 'client';
    let username = base;
    let counter = 1;
    while (await this.prisma.user.findUnique({ where: { username } })) {
      username = `${base}-${counter++}`;
    }
    return username;
  }

  private generateCompanyId(name: string): string {
    const prefix = name
      .trim()
      .split(/\s+/)
      .slice(0, 3)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('');
    const suffix = Array.from({ length: 4 }, () =>
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.charAt(
        Math.floor(Math.random() * 36),
      ),
    ).join('');
    return `${prefix || 'STX'}-${suffix}`;
  }

  // ─── Invoices ──────────────────────────────────────────────────────────────

  /**
   * Issue an On-Demand invoice (kind "on_demand"). Payable invoices go out as
   * SENT with a due date; receipts for already-paid work go straight to PAID.
   */
  async issueInvoice(args: {
    companyId: string;
    lines: BilledLine[];
    total: number;
    status: InvoiceStatus;
    paystackRef?: string | null;
    dueInDays?: number;
    serviceRequestId?: string;
    serviceOrderId?: string;
  }) {
    return this.prisma.invoice.create({
      data: {
        companyId: args.companyId,
        kind: 'on_demand',
        status: args.status,
        planNames: args.lines.map((l) => l.name),
        subtotal: args.total,
        discount: 0,
        total: args.total,
        billingCycle: 'one_time',
        paystackRef: args.paystackRef ?? null,
        dueAt: args.dueInDays
          ? new Date(Date.now() + args.dueInDays * 24 * 60 * 60 * 1000)
          : null,
        lineItems: args.lines.map((line) => ({ ...line })),
        serviceRequestId: args.serviceRequestId,
        serviceOrderId: args.serviceOrderId,
      },
    });
  }

  /** Flip an issued invoice to PAID once Paystack has confirmed the charge. */
  async markInvoicePaid(invoiceId: string, reference: string) {
    return this.prisma.invoice.update({
      where: { id: invoiceId },
      data: {
        status: InvoiceStatus.PAID,
        paystackRef: reference,
        paidAt: new Date(),
      },
    });
  }

  /** Billing-history row. Always company-scoped — see provisionAccount(). */
  async recordTransaction(args: {
    companyId: string;
    amount: number;
    description: string;
    reference: string;
  }) {
    return this.prisma.transaction.create({
      data: {
        amount: args.amount,
        description: args.description,
        status: 'Paid',
        paystackRef: args.reference,
        type: 'one_time',
        companyId: args.companyId,
      },
    });
  }

  // ─── Emails ────────────────────────────────────────────────────────────────

  /** Quote approved and invoiced — here's what to pay and where. Never throws. */
  async sendInvoiceEmail(args: {
    toEmail: string;
    toName: string;
    invoiceNumber: number;
    reference: string;
    lines: BilledLine[];
    total: number;
    dueAt: Date | null;
    payUrl: string;
  }) {
    await this.safeSend({
      toEmail: args.toEmail,
      toName: args.toName,
      subject: `Your Staxis invoice #INV-${String(args.invoiceNumber).padStart(6, '0')}`,
      html: ServiceInvoiceEmail({
        firstName: args.toName,
        invoiceNumber: args.invoiceNumber,
        reference: args.reference,
        lines: args.lines,
        total: args.total,
        dueAt: args.dueAt,
        payUrl: args.payUrl,
      }),
    });
  }

  /**
   * Payment confirmed. Attaches the PDF receipt, and tells first-time guest
   * buyers how to get into the account we just made for them.
   */
  async sendReceiptEmail(args: {
    toEmail: string;
    toName: string;
    companyName: string;
    invoiceNumber: number;
    lines: BilledLine[];
    total: number;
    reference: string;
    paidAt: Date;
    trackUrl: string;
    isNewAccount: boolean;
    strictDelivery?: boolean;
  }) {
    let pdf: string | undefined;
    try {
      pdf = await this.invoice.generatePdfBase64({
        invoiceNumber: args.invoiceNumber,
        companyName: args.companyName,
        companyEmail: args.toEmail,
        planNames: args.lines.map((l) => l.name),
        planPrices: args.lines.map((l) => ({
          name: l.quantity > 1 ? `${l.name} × ${l.quantity}` : l.name,
          price: l.lineTotal,
        })),
        subtotal: args.total,
        discount: 0,
        total: args.total,
        billingCycle: 'one_time',
        paystackRef: args.reference,
        paidAt: args.paidAt,
        nextBilling: args.paidAt,
      });
    } catch (err) {
      // A missing PDF must never cost the customer their confirmation email.
      this.logger.error(`On-Demand receipt PDF failed: ${String(err)}`);
      if (args.strictDelivery)
        throw new Error('Receipt PDF generation failed.');
    }

    const sent = await this.safeSend({
      toEmail: args.toEmail,
      toName: args.toName,
      subject: `Payment confirmed — Staxis On-Demand (₦${args.total.toLocaleString('en-NG')})`,
      html: ServiceReceiptEmail({
        firstName: args.toName,
        lines: args.lines,
        total: args.total,
        reference: args.reference,
        trackUrl: args.trackUrl,
        isNewAccount: args.isNewAccount,
      }),
      attachment: pdf
        ? {
            filename: `Staxis-Invoice-${String(args.invoiceNumber).padStart(6, '0')}.pdf`,
            base64Content: pdf,
          }
        : undefined,
    });
    if (args.strictDelivery && !sent)
      throw new Error('Receipt email delivery failed.');
  }

  /**
   * Internal heads-up to the team when a new On-Demand order is paid or a quote
   * request comes in to scope. Best-effort and silent if ADMIN_EMAIL_ADDRESS is
   * unset — a customer's purchase must never hinge on our own notification.
   */
  async sendAdminAlert(args: {
    kind: 'order' | 'request';
    reference: string; // human ref, e.g. "Order #12" / "Request #7"
    contactName: string;
    contactEmail: string;
    contactPhone?: string | null;
    companyName?: string | null;
    lines: BilledLine[];
    total?: number | null; // null for hourly/custom requests (not yet priced)
    adminUrl: string;
    note?: string | null;
  }) {
    const to = process.env.ADMIN_EMAIL_ADDRESS?.trim();
    if (!to) return;

    const naira = (n: number) => `₦${n.toLocaleString('en-NG')}`;
    const rows = args.lines
      .map(
        (l) =>
          `<tr><td style="padding:6px 12px;border-bottom:1px solid #eee;">${l.name}${l.quantity > 1 ? ` × ${l.quantity}` : ''}</td><td style="padding:6px 12px;border-bottom:1px solid #eee;text-align:right;">${naira(l.lineTotal)}</td></tr>`,
      )
      .join('');

    const isOrder = args.kind === 'order';
    const headline = isOrder
      ? `New paid order — ${args.reference}`
      : `New quote request — ${args.reference}`;
    const totalRow =
      args.total != null
        ? `<tr><td style="padding:8px 12px;font-weight:700;">Total</td><td style="padding:8px 12px;text-align:right;font-weight:700;">${naira(args.total)}</td></tr>`
        : `<tr><td style="padding:8px 12px;font-weight:700;" colspan="2">To be scoped and quoted</td></tr>`;

    const html = `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:560px;margin:0 auto;color:#0f172a;">
        <h2 style="font-size:18px;margin:0 0 4px;">${headline}</h2>
        <p style="margin:0 0 16px;color:#64748b;font-size:14px;">
          ${isOrder ? 'Payment has cleared. Kick off fulfilment when ready.' : 'A client needs this scoped and quoted.'}
        </p>
        <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:16px;">
          <tbody>${rows}${totalRow}</tbody>
        </table>
        <p style="margin:0 0 4px;font-size:14px;"><strong>${args.contactName}</strong> · ${args.contactEmail}${args.contactPhone ? ` · ${args.contactPhone}` : ''}</p>
        ${args.companyName ? `<p style="margin:0 0 4px;font-size:14px;color:#64748b;">${args.companyName}</p>` : ''}
        ${args.note ? `<p style="margin:12px 0 0;font-size:14px;background:#f8fafc;border-radius:8px;padding:12px;">${args.note}</p>` : ''}
        <p style="margin:20px 0 0;">
          <a href="${args.adminUrl}" style="display:inline-block;background:#0d0203;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:14px;font-weight:600;">Open in admin</a>
        </p>
      </div>`;

    await this.safeSend({
      toEmail: to,
      toName: 'Staxis Team',
      subject: headline,
      html,
    });
  }

  /** Email is a side effect of getting paid — it must never roll back the payment. */
  private async safeSend(
    payload: Parameters<MailService['sendMail']>[0],
  ): Promise<boolean> {
    try {
      return await this.mail.sendMail(payload);
    } catch (err) {
      this.logger.error(
        `On-Demand email to ${payload.toEmail} failed: ${String(err)}`,
      );
      return false;
    }
  }

  /** Public base URL for guest magic links. */
  get frontendUrl() {
    return primaryFrontendUrl('https://staxis.io');
  }
}
