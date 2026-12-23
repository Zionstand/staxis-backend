import { PaymentService } from './payment.service';
import { createPaymentService } from './payment.spec-helper';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { InvoiceService } from 'src/invoice/invoice.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PORTAL_EVENTS } from 'src/portal/portal-events';
import {
  AWAITING_TRANSFER,
  bankTransferDetails,
  transferCode,
} from './bank-transfer.util';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));
jest.mock('src/invoice/invoice.service', () => ({ InvoiceService: class {} }));

describe('subscription bank transfer', () => {
  const database = {
    user: { findUnique: jest.fn(), update: jest.fn() },
    plan: { findMany: jest.fn() },
    bundle: { findMany: jest.fn(), findUnique: jest.fn() },
    transaction: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    company: { findUnique: jest.fn(), update: jest.fn() },
    billingAgreement: { updateMany: jest.fn(), upsert: jest.fn() },
    invoice: { create: jest.fn(), findUnique: jest.fn() },
    paymentReceiptDelivery: { upsert: jest.fn() },
    paymentReviewAction: { create: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
  };
  const invoice = { generateProformaPdf: jest.fn() };
  const mail = { sendMail: jest.fn(), sendAdminMail: jest.fn() };
  const events = { emit: jest.fn() };
  let service: PaymentService;
  let fetchSpy: jest.SpiedFunction<typeof fetch>;

  const owner = {
    id: 'u1',
    email: 'bursar@school.test',
    firstName: 'Ada',
    lastName: 'Okafor',
    username: 'ada',
    companyId: 'c1',
    company: { id: 'c1', name: 'Grace Academy', address: '12 Allen Ave' },
  };

  beforeEach(() => {
    jest.resetAllMocks();
    process.env.PAYSTACK_SECRET_KEY = 'test-server-secret';
    process.env.BANK_TRANSFER_BANK_NAME = 'Test Bank';
    process.env.BANK_TRANSFER_ACCOUNT_NAME = 'Zionstand Digital Technologies';
    process.env.BANK_TRANSFER_ACCOUNT_NUMBER = '0123456789';
    database.user.findUnique.mockResolvedValue(owner);
    database.plan.findMany.mockResolvedValue([
      {
        id: 'p1',
        name: 'Growth',
        price: 90000,
        trackId: 't1',
        isActive: true,
        track: { title: 'Business IT' },
      },
      {
        id: 'p2',
        name: 'Care',
        price: 30000,
        trackId: 't2',
        isActive: true,
        track: { title: 'Website care' },
      },
    ]);
    database.bundle.findMany.mockResolvedValue([]);
    database.transaction.findMany.mockResolvedValue([]);
    database.transaction.findUnique.mockResolvedValue(null);
    database.transaction.create.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'tx1', date: new Date(), ...data }),
    );
    database.transaction.updateMany.mockResolvedValue({ count: 1 });
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Grace Academy',
      selectedPlans: [],
      paymentVerified: false,
      paystackCustomerCode: null,
    });
    database.company.update.mockResolvedValue({ id: 'c1' });
    database.user.update.mockResolvedValue({ id: 'u1' });
    database.invoice.findUnique.mockResolvedValue(null);
    database.invoice.create.mockResolvedValue({ id: 'inv1', invoiceNumber: 7 });
    database.paymentReceiptDelivery.upsert.mockResolvedValue({});
    database.paymentReviewAction.create.mockResolvedValue({ id: 'audit1' });
    database.paymentReviewAction.update.mockResolvedValue({});
    database.$queryRaw.mockResolvedValue([{ id: 'c1' }]);
    database.$transaction.mockImplementation(
      async (work: (db: unknown) => Promise<unknown>) => work(database),
    );
    invoice.generateProformaPdf.mockResolvedValue(Buffer.from('%PDF'));
    mail.sendMail.mockResolvedValue(true);
    service = createPaymentService(
      database as unknown as PrismaService,
      mail as unknown as MailService,
      invoice as unknown as InvoiceService,
      events as unknown as EventEmitter2,
    );
    fetchSpy = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchSpy.mockRestore());

  const request = () =>
    service.requestBankTransfer('u1', {
      selectedPlans: ['p1', 'p2'],
      billingCycle: 'annually',
    });

  /** The row requestBankTransfer saved, as findUnique would return it. */
  function savedRow(): Record<string, unknown> {
    const call = database.transaction.create.mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    const { data } = call[0];
    return { id: 'tx1', date: new Date(), companyId: 'c1', ...data };
  }

  it('is off, with a clear message, until all bank details are configured', async () => {
    delete process.env.BANK_TRANSFER_ACCOUNT_NUMBER;
    expect(bankTransferDetails()).toBeNull();
    expect(service.bankTransferAvailability()).toEqual({ available: false });
    await expect(request()).rejects.toThrow('Bank transfer is not available');
    expect(database.transaction.create).not.toHaveBeenCalled();
  });

  it('prices on the server, parks the checkout and emails a proforma', async () => {
    const result = await request();
    // 120,000 x 12 = 1,440,000, less 7.5% for two plans and 10% for annual.
    expect(result.amount).toBe(1188000);
    expect(result.status).toBe(AWAITING_TRANSFER);
    expect(result.code).toMatch(/^STX-[0-9A-F]{8}$/);
    expect(result.bank?.accountNumber).toBe('0123456789');
    const row = savedRow();
    expect(row.status).toBe(AWAITING_TRANSFER);
    expect(String(row.paystackRef)).toMatch(/^staxis-transfer-/);
    expect(String(row.description)).toMatch(/Subscription$/);
    expect(invoice.generateProformaPdf).toHaveBeenCalledWith(
      expect.objectContaining({ total: 1188000, code: result.code }),
    );
    expect(mail.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: 'bursar@school.test',
        attachment: expect.objectContaining({
          filename: `Proforma-${result.code}.pdf`,
        }) as unknown,
      }),
    );
    // Never touches Paystack.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns the open request instead of issuing a second invoice', async () => {
    await request();
    database.transaction.findMany.mockResolvedValue([savedRow()]);
    database.transaction.create.mockClear();
    const again = await request();
    expect(again.reused).toBe(true);
    expect(database.transaction.create).not.toHaveBeenCalled();
  });

  it('refuses to confirm an amount that differs from the invoice', async () => {
    await request();
    database.transaction.findUnique.mockResolvedValue(savedRow());
    await expect(
      service.confirmBankTransfer(
        'admin1',
        String(savedRow().paystackRef),
        1187999.99,
        'GTB alert',
      ),
    ).rejects.toThrow('does not match the invoice total');
    expect(database.transaction.updateMany).not.toHaveBeenCalled();
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it('settles a confirmed transfer through the card settlement path', async () => {
    await request();
    const row = savedRow();
    database.transaction.findUnique.mockResolvedValue(row);
    const outcome = await service.confirmBankTransfer(
      'admin1',
      String(row.paystackRef),
      1188000,
      'Seen on statement 21 Dec',
    );
    expect(outcome).toEqual(expect.objectContaining({ requiresReview: false }));
    expect(fetchSpy).not.toHaveBeenCalled();
    // Only an awaiting transfer may be flipped to Paid, exactly once.
    expect(database.transaction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: {
            in: expect.arrayContaining([AWAITING_TRANSFER]) as unknown,
          },
        }) as unknown,
        data: expect.objectContaining({ status: 'Paid' }) as unknown,
      }),
    );
    expect(database.company.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentVerified: true,
          selectedPlans: ['p1', 'p2'],
          subscriptionType: 'annually',
          amount: 1188000,
        }) as unknown,
      }),
    );
    expect(database.invoice.create).toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledWith(PORTAL_EVENTS.COMPANY_PAID, {
      companyId: 'c1',
    });
    expect(database.paymentReviewAction.update).toHaveBeenLastCalledWith({
      where: { id: 'audit1' },
      data: { result: 'SETTLED' },
    });
  });

  it('rejects a stored request whose total was altered after signing', async () => {
    await request();
    const row = savedRow();
    const snapshot = row.checkoutSnapshot as Record<string, unknown>;
    const tampered = {
      ...row,
      checkoutSnapshot: { ...snapshot, amount: 1000 },
    };
    database.transaction.findUnique.mockResolvedValue(tampered);
    await expect(
      service.confirmBankTransfer(
        'admin1',
        String(row.paystackRef),
        1000,
        'note',
      ),
    ).rejects.toThrow('does not match the initialized checkout');
    expect(database.company.update).not.toHaveBeenCalled();
    expect(database.paymentReviewAction.update).toHaveBeenLastCalledWith({
      where: { id: 'audit1' },
      data: { result: 'FAILED' },
    });
  });

  it('cannot be settled through the card reconcile path', async () => {
    await request();
    database.transaction.findUnique.mockResolvedValue(savedRow());
    await expect(
      service.reconcileReference(String(savedRow().paystackRef)),
    ).rejects.toThrow('Payment cannot be settled');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it("does not show or cancel another client's invoice", async () => {
    await request();
    database.transaction.findUnique.mockResolvedValue({
      ...savedRow(),
      company: owner.company,
    });
    database.user.findUnique.mockResolvedValue({
      ...owner,
      id: 'u2',
      companyId: 'c2',
    });
    const reference = String(savedRow().paystackRef);
    await expect(service.getProformaPdf('u2', reference)).rejects.toThrow(
      'Invoice not found',
    );
    await expect(
      service.cancelOwnBankTransfer('u2', reference),
    ).rejects.toThrow('Invoice not found');
  });

  it('settles a late transfer whose invoice already expired', async () => {
    await request();
    const row: Record<string, unknown> = {
      ...savedRow(),
      status: 'Expired',
    };
    database.transaction.findUnique.mockResolvedValue(row);
    await service.confirmBankTransfer(
      'admin1',
      String(row.paystackRef),
      Number(row.amount),
      'arrived late',
    );
    expect(database.company.update).toHaveBeenCalled();
  });

  it('issues a new invoice once the matching one is past due', async () => {
    await request();
    const row = savedRow();
    const snapshot = row.checkoutSnapshot as {
      bankTransfer: Record<string, unknown>;
    };
    database.transaction.findMany.mockResolvedValue([
      {
        ...row,
        checkoutSnapshot: {
          ...snapshot,
          bankTransfer: {
            ...snapshot.bankTransfer,
            dueAt: new Date(Date.now() - 1000).toISOString(),
          },
        },
      },
    ]);
    const again = await request();
    expect(again.reused).toBe(false);
    expect(database.transaction.updateMany).toHaveBeenCalledWith({
      where: { id: 'tx1', status: AWAITING_TRANSFER },
      data: { status: 'Expired' },
    });
  });

  it('welcomes only the owner of a first payment made by transfer', async () => {
    await request();
    const paid = { ...savedRow(), status: 'Paid' };
    const answer = (rows: unknown[]) =>
      database.transaction.findMany.mockImplementation(
        ({ where }: { where: { status: string } }) =>
          Promise.resolve(where.status === 'Paid' ? rows : []),
      );
    answer([paid]);
    await expect(service.getBankTransfers('u1')).resolves.toEqual({
      transfers: [],
      welcome: { reference: savedRow().paystackRef },
    });
    expect((await service.getBankTransfers('u2')).welcome).toBeNull();
    answer([paid, { ...paid, id: 'older' }]);
    expect((await service.getBankTransfers('u1')).welcome).toBeNull();
    answer([{ ...paid, paystackRef: 'staxis-mobile-1' }]);
    expect((await service.getBankTransfers('u1')).welcome).toBeNull();
  });

  it('derives a stable narration code from the reference', () => {
    expect(
      transferCode('staxis-transfer-3f9a2c71-0000-4000-8000-000000000000'),
    ).toBe('STX-3F9A2C71');
  });
});
