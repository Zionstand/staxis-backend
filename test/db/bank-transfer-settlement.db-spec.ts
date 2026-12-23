import { EventEmitter2 } from '@nestjs/event-emitter';
import { InvoiceService } from 'src/invoice/invoice.service';
import { MailService } from 'src/mail/mail.service';
import { PaymentService } from 'src/payment/payment.service';
import { createPaymentService } from 'src/payment/payment.spec-helper';
import { PrismaService } from 'src/prisma/prisma.service';
import { connect, reset } from './database';

jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));
jest.mock('src/invoice/invoice.service', () => ({ InvoiceService: class {} }));

describe('subscription settlement on real Postgres', () => {
  let prisma: PrismaService;
  let service: PaymentService;
  let userId: string;
  let planId: string;

  beforeAll(async () => {
    process.env.PAYSTACK_SECRET_KEY = 'test-server-secret';
    process.env.BANK_TRANSFER_BANK_NAME = 'Test Bank';
    process.env.BANK_TRANSFER_ACCOUNT_NAME = 'Test Account';
    process.env.BANK_TRANSFER_ACCOUNT_NUMBER = '0123456789';
    prisma = await connect();
  });
  afterAll(() => prisma.onModuleDestroy());

  beforeEach(async () => {
    await reset(prisma);
    const mail = {
      sendMail: jest.fn().mockResolvedValue(true),
      sendAdminMail: jest.fn().mockResolvedValue(true),
    };
    const invoices = {
      generateProformaPdf: jest.fn().mockResolvedValue(Buffer.from('%PDF')),
    };
    service = createPaymentService(
      prisma,
      mail as unknown as MailService,
      invoices as unknown as InvoiceService,
      new EventEmitter2(),
    );
    const track = await prisma.track.create({
      data: { label: 'IT', color: '#000', title: 'IT', subtitle: 'IT' },
    });
    const plan = await prisma.plan.create({
      data: {
        name: 'Essentials',
        price: 90000.5,
        forLabel: 'Small teams',
        trackId: track.id,
      },
    });
    const company = await prisma.company.create({
      data: { name: 'Acme', slug: 'acme', companyID: 'ACM-1' },
    });
    const user = await prisma.user.create({
      data: {
        email: 'owner@example.test',
        username: 'owner',
        firstName: 'Ada',
        lastName: 'Okafor',
        companyId: company.id,
      },
    });
    planId = plan.id;
    userId = user.id;
  });

  async function requestTransfer() {
    const transfer = await service.requestBankTransfer(userId, {
      selectedPlans: [planId],
      billingCycle: 'monthly',
    });
    const row = await prisma.transaction.findFirstOrThrow();
    return { reference: row.paystackRef!, amount: transfer.amount! };
  }

  const confirm = (reference: string, amount: number) =>
    service.confirmBankTransfer('admin-1', reference, amount, 'received');

  it('settles once: paid ledger row, invoice, receipt and active company', async () => {
    const { reference, amount } = await requestTransfer();
    expect(amount).toBe(90000.5);

    await confirm(reference, amount);

    expect(await prisma.transaction.findMany()).toMatchObject([
      { status: 'Paid', amount: 90000.5 },
    ]);
    expect(await prisma.invoice.findMany()).toMatchObject([
      { paystackRef: reference, total: 90000.5 },
    ]);
    expect(await prisma.paymentReceiptDelivery.count()).toBe(1);
    expect(await prisma.company.findFirstOrThrow()).toMatchObject({
      status: 'ACTIVE',
      paymentVerified: true,
      selectedPlans: [planId],
    });
  });

  it('records one payment when two confirmations race', async () => {
    const { reference, amount } = await requestTransfer();

    const results = await Promise.allSettled([
      confirm(reference, amount),
      confirm(reference, amount),
    ]);

    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    expect(await prisma.transaction.count({ where: { status: 'Paid' } })).toBe(
      1,
    );
    expect(await prisma.invoice.count()).toBe(1);
    expect(await prisma.paymentReceiptDelivery.count()).toBe(1);
  });
});
