import { servicePeriodStart } from 'src/utils/billing-cycle';
import { primaryFrontendUrl } from 'src/utils/frontend-url';
import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import PDFDocument from 'pdfkit';

// ─── Brand constants ──────────────────────────────────────────────────────────
const BRAND = {
  name: 'Staxis',
  company: 'Zionstand Digital Technologies Limited',
  rc: 'RC: 7676055',
  address: 'Lagos, Nigeria',
  email: process.env.SUPPORT_EMAIL_ADDRESS ?? 'support@staxis.io',
  get website() {
    return primaryFrontendUrl('https://staxis.io');
  },
  accent: '#e11d48', // primary red
  dark: '#0f172a',
  muted: '#64748b',
  light: '#f8fafc',
  border: '#e2e8f0',
};

export interface ProformaData {
  code: string;
  reference: string;
  companyName: string;
  companyAddress?: string | null;
  companyEmail: string;
  lines: { name: string; amount: number }[];
  subtotal: number;
  discount: number;
  total: number;
  billingCycle: string;
  issuedAt: Date;
  dueAt: Date;
  bank: { bankName: string; accountName: string; accountNumber: string };
}

// The standard PDF fonts have no Naira glyph, so amounts print as "NGN".
const ngn = (n: number) =>
  `NGN ${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface InvoiceData {
  invoiceNumber: number;
  companyName: string;
  companyAddress?: string | null;
  companyEmail: string;
  planNames: string[];
  planPrices: { name: string; price: number }[];
  subtotal: number;
  discount: number;
  total: number;
  billingCycle: string;
  paystackRef: string;
  paidAt: Date;
  nextBilling: Date | null;
  requiresReview?: boolean;
}

@Injectable()
export class InvoiceService {
  constructor(private prisma: PrismaService) {}

  /**
   * Create an Invoice record in DB and return its number.
   */
  async createInvoiceRecord(data: {
    companyId: string;
    planNames: string[];
    subtotal: number;
    discount: number;
    total: number;
    billingCycle: string;
    paystackRef: string;
    nextBilling: Date | null;
  }) {
    return this.prisma.invoice.create({
      data: {
        companyId: data.companyId,
        planNames: data.planNames,
        subtotal: data.subtotal,
        discount: data.discount,
        total: data.total,
        billingCycle: data.billingCycle,
        paystackRef: data.paystackRef,
        nextBilling: data.nextBilling,
      },
    });
  }

  /**
   * Generate a PDF invoice buffer. Returns a base64-encoded string
   * ready for Mailjet attachment.
   */
  generatePdfBase64(data: InvoiceData): Promise<string> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 50, size: 'A4' });
      const chunks: Buffer[] = [];

      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks).toString('base64')));
      doc.on('error', reject);

      const W = 595 - 100; // usable width (A4 minus 2×50 margin)
      const cycleLabel = this.cycleLabel(data.billingCycle);

      // ── Header ────────────────────────────────────────────────────────────
      doc.rect(0, 0, 595, 90).fill(BRAND.dark);

      doc
        .font('Helvetica-Bold')
        .fontSize(22)
        .fillColor('#ffffff')
        .text(BRAND.name.toUpperCase(), 50, 28, { continued: true })
        .font('Helvetica')
        .fontSize(9)
        .fillColor('#94a3b8')
        .text(`  by ${BRAND.company}`, { continued: false });

      doc
        .fontSize(8)
        .fillColor('#94a3b8')
        .text(
          `${BRAND.address}  ·  ${BRAND.email}  ·  ${BRAND.website}`,
          50,
          55,
        );

      doc.fillColor('#ffffff').fontSize(8).text(BRAND.rc, 50, 68);

      // ── INVOICE label + number ─────────────────────────────────────────────
      doc.moveDown(2);
      const invoiceTop = doc.y;

      doc
        .font('Helvetica-Bold')
        .fontSize(20)
        .fillColor(BRAND.dark)
        .text(
          data.requiresReview ? 'PAYMENT RECEIPT' : 'INVOICE',
          50,
          invoiceTop,
        );

      doc
        .font('Helvetica')
        .fontSize(10)
        .fillColor(BRAND.muted)
        .text(
          `#INV-${String(data.invoiceNumber).padStart(6, '0')}`,
          50,
          invoiceTop + 26,
        );

      // ── PAID stamp ────────────────────────────────────────────────────────
      doc.rect(440, invoiceTop, 105, 36).fillAndStroke('#dcfce7', '#16a34a');

      doc
        .font('Helvetica-Bold')
        .fontSize(14)
        .fillColor('#16a34a')
        .text('PAID', 448, invoiceTop + 10, { width: 89, align: 'center' });

      doc.moveDown(0.5);

      // ── Bill To / Invoice meta (two-column) ───────────────────────────────
      const metaTop = invoiceTop + 60;

      // Left: Bill To
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(BRAND.muted)
        .text('BILL TO', 50, metaTop);

      doc
        .font('Helvetica-Bold')
        .fontSize(11)
        .fillColor(BRAND.dark)
        .text(data.companyName, 50, metaTop + 14);

      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor(BRAND.muted)
        .text(data.companyEmail, 50, metaTop + 30);

      if (data.companyAddress) {
        doc.text(data.companyAddress, 50, metaTop + 44);
      }

      // Right: Invoice details
      const rightX = 380;
      const rows: [string, string][] = [
        [
          'Invoice Date:',
          data.paidAt.toLocaleDateString('en-NG', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          }),
        ],
        ['Invoice No.:', `INV-${String(data.invoiceNumber).padStart(6, '0')}`],
        ['Billing Cycle:', cycleLabel],
        [
          'Service Period:',
          data.requiresReview
            ? 'Not activated: under review'
            : `${servicePeriodStart(data.paidAt, data.nextBilling, data.billingCycle).toLocaleDateString('en-NG', { month: 'short', year: 'numeric' })} – ${data.nextBilling?.toLocaleDateString('en-NG', { month: 'short', year: 'numeric' }) ?? 'Not assigned'}`,
        ],
        ['Reference:', data.paystackRef],
      ];

      rows.forEach(([label, value], i) => {
        const y = metaTop + i * 16;
        doc
          .font('Helvetica-Bold')
          .fontSize(8)
          .fillColor(BRAND.muted)
          .text(label, rightX, y, { width: 90, align: 'right' });
        doc
          .font('Helvetica')
          .fontSize(8)
          .fillColor(BRAND.dark)
          .text(value, rightX + 95, y, { width: 120 });
      });

      // ── Line items table ──────────────────────────────────────────────────
      const tableTop = metaTop + 115;

      // Table header
      doc.rect(50, tableTop, W, 24).fill(BRAND.dark);
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#ffffff');
      doc.text('Description', 60, tableTop + 7);
      doc.text('Cycle', 310, tableTop + 7, { width: 80, align: 'center' });
      doc.text('Amount', 440, tableTop + 7, { width: 100, align: 'right' });

      // Rows
      let rowY = tableTop + 24;
      data.planPrices.forEach((plan, i) => {
        const bg = i % 2 === 0 ? '#ffffff' : BRAND.light;
        doc.rect(50, rowY, W, 26).fill(bg);
        doc.font('Helvetica').fontSize(9).fillColor(BRAND.dark);
        doc.text(plan.name, 60, rowY + 8);
        doc.text(cycleLabel, 310, rowY + 8, { width: 80, align: 'center' });
        doc.text(`₦${plan.price.toLocaleString('en-NG')}`, 440, rowY + 8, {
          width: 100,
          align: 'right',
        });
        rowY += 26;
      });

      // ── Totals ────────────────────────────────────────────────────────────
      doc.rect(50, rowY, W, 1).fill(BRAND.border);
      rowY += 8;

      const totalsX = 380;

      if (data.discount > 0) {
        this.totalRow(
          doc,
          'Subtotal',
          `₦${data.subtotal.toLocaleString('en-NG')}`,
          totalsX,
          rowY,
          false,
        );
        rowY += 22;
        this.totalRow(
          doc,
          'Bundle Discount',
          `-₦${data.discount.toLocaleString('en-NG')}`,
          totalsX,
          rowY,
          false,
          '#16a34a',
        );
        rowY += 22;
        doc.rect(totalsX, rowY, W - (totalsX - 50), 1).fill(BRAND.border);
        rowY += 8;
      }

      // Total row highlight
      doc.rect(totalsX, rowY, W - (totalsX - 50), 32).fill(BRAND.dark);
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#ffffff');
      doc.text('TOTAL PAID', totalsX + 8, rowY + 9, { width: 120 });
      doc.text(
        `₦${data.total.toLocaleString('en-NG')}`,
        totalsX + 8,
        rowY + 9,
        { width: W - (totalsX - 50) - 16, align: 'right' },
      );
      rowY += 50;

      // ── Payment info ──────────────────────────────────────────────────────
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(BRAND.muted)
        .text('PAYMENT INFORMATION', 50, rowY);

      rowY += 14;
      doc.font('Helvetica').fontSize(9).fillColor(BRAND.dark);
      doc.text(
        data.paystackRef.startsWith('staxis-transfer-')
          ? 'Method: Bank transfer (confirmed by Staxis)'
          : 'Method: Paystack (Card / Bank Transfer)',
        50,
        rowY,
      );
      doc.text(`Transaction Reference: ${data.paystackRef}`, 50, rowY + 14);
      if (data.requiresReview) {
        doc.text(
          'Payment received for an older checkout. Administrator review is required. Your newer subscription is unchanged.',
          50,
          rowY + 46,
          { width: W },
        );
      }
      doc.text(
        `Payment Date: ${data.paidAt.toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' })}`,
        50,
        rowY + 28,
      );

      // ── Footer ────────────────────────────────────────────────────────────
      const footerY = 760;
      doc.rect(0, footerY, 595, 82).fill(BRAND.light);
      doc.rect(0, footerY, 595, 1).fill(BRAND.border);

      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor(BRAND.muted)
        .text(
          `This is a computer-generated invoice and does not require a physical signature.`,
          50,
          footerY + 12,
          { width: W, align: 'center' },
        );

      doc
        .fontSize(8)
        .text(`Questions? Contact us at ${BRAND.email}`, 50, footerY + 28, {
          width: W,
          align: 'center',
        });

      doc
        .font('Helvetica-Bold')
        .fontSize(7)
        .fillColor(BRAND.muted)
        .text(
          `© ${new Date().getFullYear()} ${BRAND.company}  ·  ${BRAND.rc}`,
          50,
          footerY + 46,
          { width: W, align: 'center' },
        );

      doc.end();
    });
  }

  /**
   * A proforma invoice: what a bank-transfer client is asked to pay, for their
   * approval process. It is not a tax invoice and carries no invoice number;
   * the numbered invoice is issued when payment is confirmed.
   */
  generateProformaPdf(data: ProformaData): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 50, size: 'A4' });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const W = 595 - 100;
      const cycleLabel = this.cycleLabel(data.billingCycle);
      const date = (d: Date) =>
        d.toLocaleDateString('en-NG', {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        });

      doc.rect(0, 0, 595, 90).fill(BRAND.dark);
      doc
        .font('Helvetica-Bold')
        .fontSize(22)
        .fillColor('#ffffff')
        .text(BRAND.name.toUpperCase(), 50, 28, { continued: true })
        .font('Helvetica')
        .fontSize(9)
        .fillColor('#94a3b8')
        .text(`  by ${BRAND.company}`, { continued: false });
      doc
        .fontSize(8)
        .fillColor('#94a3b8')
        .text(
          `${BRAND.address}  ·  ${BRAND.email}  ·  ${BRAND.website}`,
          50,
          55,
        );
      doc.fillColor('#ffffff').fontSize(8).text(BRAND.rc, 50, 68);

      const top = 120;
      doc
        .font('Helvetica-Bold')
        .fontSize(20)
        .fillColor(BRAND.dark)
        .text('PROFORMA INVOICE', 50, top);
      doc
        .font('Helvetica')
        .fontSize(10)
        .fillColor(BRAND.muted)
        .text(data.code, 50, top + 26);

      doc.rect(420, top, 125, 36).fillAndStroke('#fef3c7', '#d97706');
      doc
        .font('Helvetica-Bold')
        .fontSize(11)
        .fillColor('#b45309')
        .text('AWAITING PAYMENT', 424, top + 12, {
          width: 117,
          align: 'center',
        });

      const metaTop = top + 60;
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(BRAND.muted)
        .text('BILL TO', 50, metaTop);
      doc
        .font('Helvetica-Bold')
        .fontSize(11)
        .fillColor(BRAND.dark)
        .text(data.companyName, 50, metaTop + 14, { width: 300 });
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor(BRAND.muted)
        .text(data.companyEmail, 50, metaTop + 30, { width: 300 });
      if (data.companyAddress)
        doc.text(data.companyAddress, 50, metaTop + 44, { width: 300 });

      const rows: [string, string][] = [
        ['Issued:', date(data.issuedAt)],
        ['Pay by:', date(data.dueAt)],
        ['Billing cycle:', cycleLabel],
        ['Reference:', data.code],
      ];
      rows.forEach(([label, value], i) => {
        const y = metaTop + i * 16;
        doc
          .font('Helvetica-Bold')
          .fontSize(8)
          .fillColor(BRAND.muted)
          .text(label, 380, y, { width: 80, align: 'right' });
        doc
          .font('Helvetica')
          .fontSize(8)
          .fillColor(BRAND.dark)
          .text(value, 465, y, { width: 90 });
      });

      const tableTop = metaTop + 90;
      doc.rect(50, tableTop, W, 24).fill(BRAND.dark);
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#ffffff');
      doc.text('Plan', 60, tableTop + 7);
      doc.text('Cycle', 310, tableTop + 7, { width: 80, align: 'center' });
      doc.text('Amount', 420, tableTop + 7, { width: 120, align: 'right' });

      let rowY = tableTop + 24;
      data.lines.forEach((line, i) => {
        doc.rect(50, rowY, W, 26).fill(i % 2 === 0 ? '#ffffff' : BRAND.light);
        doc.font('Helvetica').fontSize(9).fillColor(BRAND.dark);
        doc.text(line.name, 60, rowY + 8, { width: 240 });
        doc.text(cycleLabel, 310, rowY + 8, { width: 80, align: 'center' });
        doc.text(ngn(line.amount), 420, rowY + 8, {
          width: 120,
          align: 'right',
        });
        rowY += 26;
      });

      doc.rect(50, rowY, W, 1).fill(BRAND.border);
      rowY += 8;
      const totalsX = 350;
      if (data.discount > 0) {
        this.totalRow(
          doc,
          'Subtotal',
          ngn(data.subtotal),
          totalsX,
          rowY,
          false,
        );
        rowY += 22;
        this.totalRow(
          doc,
          'Discounts',
          `-${ngn(data.discount)}`,
          totalsX,
          rowY,
          false,
          '#16a34a',
        );
        rowY += 22;
      }
      doc.rect(totalsX, rowY, W - (totalsX - 50), 32).fill(BRAND.dark);
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#ffffff');
      doc.text('TOTAL DUE', totalsX + 8, rowY + 10, { width: 90 });
      doc.text(ngn(data.total), totalsX + 8, rowY + 10, {
        width: W - (totalsX - 50) - 16,
        align: 'right',
      });
      rowY += 52;

      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(BRAND.muted)
        .text('PAY BY BANK TRANSFER', 50, rowY);
      rowY += 14;
      const bankRows: [string, string][] = [
        ['Bank', data.bank.bankName],
        ['Account name', data.bank.accountName],
        ['Account number', data.bank.accountNumber],
        ['Amount', ngn(data.total)],
        ['Narration', data.code],
      ];
      bankRows.forEach(([label, value]) => {
        doc
          .font('Helvetica')
          .fontSize(9)
          .fillColor(BRAND.muted)
          .text(label, 50, rowY, { width: 110 });
        doc
          .font('Helvetica-Bold')
          .fontSize(9)
          .fillColor(BRAND.dark)
          .text(value, 165, rowY, { width: 330 });
        rowY += 15;
      });
      rowY += 6;
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor(BRAND.dark)
        .text(
          `Put ${data.code} in the narration and pay the exact total. Your subscription starts when we confirm the payment has arrived, and we then email your numbered invoice and receipt.`,
          50,
          rowY,
          { width: W },
        );

      const footerY = 760;
      doc.rect(0, footerY, 595, 82).fill(BRAND.light);
      doc.rect(0, footerY, 595, 1).fill(BRAND.border);
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor(BRAND.muted)
        .text(
          'This proforma invoice is a request for payment, not a receipt. It does not require a signature.',
          50,
          footerY + 12,
          { width: W, align: 'center' },
        );
      doc
        .fontSize(8)
        .text(`Questions? Contact us at ${BRAND.email}`, 50, footerY + 28, {
          width: W,
          align: 'center',
        });
      doc
        .font('Helvetica-Bold')
        .fontSize(7)
        .fillColor(BRAND.muted)
        .text(
          `© ${new Date().getFullYear()} ${BRAND.company}  ·  ${BRAND.rc}`,
          50,
          footerY + 46,
          { width: W, align: 'center' },
        );
      doc.end();
    });
  }

  // ── helpers ─────────────────────────────────────────────────────────────────

  private totalRow(
    doc: PDFKit.PDFDocument,
    label: string,
    value: string,
    x: number,
    y: number,
    bold: boolean,
    color = BRAND.dark,
  ) {
    const availW = 595 - 50 - (x - 50);
    doc
      .font(bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(9)
      .fillColor(BRAND.muted)
      .text(label, x + 8, y + 5, { width: 100 });
    doc
      .font(bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(9)
      .fillColor(color)
      .text(value, x + 8, y + 5, { width: availW - 16, align: 'right' });
  }

  private cycleLabel(cycle: string) {
    return cycle === 'annually'
      ? 'Annual'
      : cycle === 'quarterly'
        ? 'Quarterly'
        : 'Monthly';
  }
}
