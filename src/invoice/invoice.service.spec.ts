import { InvoiceService } from './invoice.service';
import { PrismaService } from 'src/prisma/prisma.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

describe('payment receipt PDF generation', () => {
  it.each([false, true])(
    'generates a valid PDF with review required=%s',
    async (requiresReview) => {
      const service = new InvoiceService({} as PrismaService);
      const encoded = await service.generatePdfBase64({
        invoiceNumber: 1,
        companyName: 'Test Company',
        companyEmail: 'customer@example.test',
        planNames: ['Essentials'],
        planPrices: [{ name: 'Essentials', price: 1000 }],
        subtotal: 1000,
        discount: 0,
        total: 1000,
        billingCycle: 'monthly',
        paystackRef: 'test-receipt',
        paidAt: new Date('2026-10-11T10:00:00Z'),
        nextBilling: requiresReview ? null : new Date('2026-11-10T10:00:00Z'),
        requiresReview,
      });
      const pdf = Buffer.from(encoded, 'base64');
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.toString('latin1')).toContain('%%EOF');
    },
  );
});
