import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { InvoiceService } from 'src/invoice/invoice.service';
import { OndemandBillingService } from './ondemand-billing.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

describe('durable on-demand receipt delivery', () => {
  const mail = { sendMail: jest.fn() };
  const invoice = { generatePdfBase64: jest.fn() };
  const receipt = {
    toEmail: 'payer@example.test',
    toName: 'Payer',
    companyName: 'Company',
    invoiceNumber: 1,
    lines: [{ name: 'Service', unitPrice: 100, quantity: 1, lineTotal: 100 }],
    total: 100,
    reference: 'bound-ref',
    paidAt: new Date('2026-10-01'),
    trackUrl: 'https://app.example.test/on-demand/track/token',
    isNewAccount: false,
    strictDelivery: true,
  };
  let billing: OndemandBillingService;
  beforeEach(() => {
    jest.resetAllMocks();
    invoice.generatePdfBase64.mockResolvedValue('pdf-base64');
    mail.sendMail.mockResolvedValue(true);
    billing = new OndemandBillingService(
      {} as PrismaService,
      mail as unknown as MailService,
      invoice as unknown as InvoiceService,
    );
  });
  it('rejects a false mail result so the outbox can retry', async () => {
    mail.sendMail.mockResolvedValue(false);
    await expect(billing.sendReceiptEmail(receipt)).rejects.toThrow(
      'Receipt email delivery failed',
    );
  });
  it('keeps PDF failures retryable rather than marking an incomplete receipt delivered', async () => {
    invoice.generatePdfBase64.mockRejectedValue(new Error('PDF unavailable'));
    await expect(billing.sendReceiptEmail(receipt)).rejects.toThrow(
      'Receipt PDF generation failed',
    );
    expect(mail.sendMail).not.toHaveBeenCalled();
  });
  it('passes the receipt attachment when delivery succeeds', async () => {
    await expect(billing.sendReceiptEmail(receipt)).resolves.toBeUndefined();
    expect(mail.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: receipt.toEmail,
        attachment: {
          filename: 'Staxis-Invoice-000001.pdf',
          base64Content: 'pdf-base64',
        },
      }),
    );
  });

  it('reuses the payer company committed by another checkout before acquiring the user lock', async () => {
    const account = {
      id: 'payer',
      companyId: null,
      firstName: 'Payer',
      email: 'payer@example.test',
    };
    const database = {
      $queryRaw: jest.fn(),
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ ...account, companyId: 'winner-company' }),
        updateMany: jest.fn(),
      },
      company: { create: jest.fn() },
    };
    const prisma = {
      user: { findFirst: jest.fn().mockResolvedValue(account) },
      $transaction: jest.fn((work: (db: unknown) => Promise<unknown>) =>
        work(database),
      ),
    };
    const service = new OndemandBillingService(
      prisma as unknown as PrismaService,
      mail as unknown as MailService,
      invoice as unknown as InvoiceService,
    );
    await expect(
      service.provisionAccount({ email: account.email }),
    ).resolves.toMatchObject({ userId: 'payer', companyId: 'winner-company' });
    expect(database.$queryRaw).toHaveBeenCalledTimes(1);
    expect(database.company.create).not.toHaveBeenCalled();
    expect(database.user.updateMany).not.toHaveBeenCalled();
  });
});
