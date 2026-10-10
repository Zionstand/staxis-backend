import { PaymentService } from './payment.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { InvoiceService } from 'src/invoice/invoice.service';
import { EventEmitter2 } from '@nestjs/event-emitter';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));
jest.mock('src/invoice/invoice.service', () => ({ InvoiceService: class {} }));

const dto = {
  reference: 'legacy-ref',
  selectedPlans: ['p1'],
  amount: 1000,
  billingCycle: 'monthly',
};

describe('subscription payment trust boundaries', () => {
  const database = {
    user: { findUnique: jest.fn() },
    plan: { findMany: jest.fn() },
    transaction: { findUnique: jest.fn() },
    bundle: { findMany: jest.fn() },
    $transaction: jest.fn(),
  };
  let service: PaymentService;
  let request: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    jest.resetAllMocks();
    process.env.PAYSTACK_SECRET_KEY = 'test-server-secret';
    process.env.FRONTEND_URL = 'https://dashboard.example.test';
    database.user.findUnique.mockResolvedValue({
      id: 'u1',
      email: 'user@example.test',
      companyId: 'c1',
      company: { id: 'c1', selectedPlans: ['p1'] },
    });
    database.transaction.findUnique.mockResolvedValue(null);
    database.bundle.findMany.mockResolvedValue([]);
    database.plan.findMany.mockResolvedValue([
      { id: 'p1', price: 1000, trackId: 't1' },
    ]);
    service = new PaymentService(
      database as unknown as PrismaService,
      {} as MailService,
      {} as InvoiceService,
      new EventEmitter2(),
    );
    request = jest.spyOn(global, 'fetch');
  });
  afterEach(() => {
    request.mockRestore();
  });

  function provider(overrides: Record<string, unknown> = {}) {
    request.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          status: true,
          data: {
            status: 'success',
            reference: dto.reference,
            currency: 'NGN',
            amount: 100000,
            customer: { email: 'user@example.test' },
            ...overrides,
          },
        }),
    } as Response);
  }

  it('initializes using server prices and both period and bundle discounts', async () => {
    database.plan.findMany.mockResolvedValue([
      { id: 'p1', price: 1000, trackId: 't1' },
      { id: 'p2', price: 2000, trackId: 't2' },
    ]);
    request.mockImplementation((_url, init) => {
      const sent = JSON.parse(init?.body as string) as {
        reference: string;
        amount: number;
        currency: string;
        metadata: string;
        callback_url: string;
      };
      expect(sent.amount).toBe(787500);
      expect(sent.currency).toBe('NGN');
      expect(sent.callback_url).toBe('https://dashboard.example.test/billing');
      expect(JSON.parse(sent.metadata) as unknown).toEqual(
        expect.objectContaining({
          signature: expect.stringMatching(/^[a-f0-9]{64}$/) as unknown,
        }),
      );
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            status: true,
            data: {
              reference: sent.reference,
              authorization_url: 'https://checkout.paystack.com/test',
            },
          }),
      } as Response);
    });
    await expect(
      service.initializePayment('u1', {
        selectedPlans: ['p1', 'p2'],
        billingCycle: 'quarterly',
      }),
    ).resolves.toMatchObject({
      amount: 7875,
      discountAmount: 1125,
      mode: 'replace',
    });
  });

  it('rejects unavailable or multiple plans from the same track before charging', async () => {
    database.plan.findMany.mockResolvedValueOnce([]);
    await expect(
      service.initializePayment('u1', {
        selectedPlans: ['missing'],
        billingCycle: 'monthly',
      }),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    database.plan.findMany.mockResolvedValue([
      { id: 'p1', price: 1000, trackId: 't1' },
      { id: 'p2', price: 1000, trackId: 't1' },
    ]);
    await expect(
      service.initializePayment('u1', {
        selectedPlans: ['p1', 'p2'],
        billingCycle: 'monthly',
      }),
    ).rejects.toThrow();
  });

  it.each([
    { currency: 'USD' },
    { amount: 1 },
    { customer: { email: 'other@example.test' } },
    { reference: 'other-ref' },
    { status: 'pending' },
  ])(
    'rejects mismatched or incomplete provider transaction %j',
    async (overrides) => {
      provider(overrides);
      await expect(service.verifyPayment('u1', { ...dto })).rejects.toThrow();
      expect(database.$transaction).not.toHaveBeenCalled();
    },
  );

  it('accepts signed mobile checkout despite provider metadata key reordering and commits atomically', async () => {
    let initialized: { reference: string; metadata: string } | undefined;
    request.mockImplementationOnce((_url, init) => {
      initialized = JSON.parse(init?.body as string) as typeof initialized;
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            status: true,
            data: {
              reference: initialized?.reference,
              authorization_url: 'https://checkout.paystack.com/test',
            },
          }),
      } as Response);
    });
    const checkout = await service.initializePayment('u1', {
      selectedPlans: ['p1'],
      billingCycle: 'monthly',
    });
    const metadata = JSON.parse(initialized!.metadata) as {
      checkout: Record<string, unknown>;
      signature: string;
    };
    metadata.checkout = Object.fromEntries(
      Object.entries(metadata.checkout).reverse(),
    );
    provider({ reference: checkout.reference, metadata });
    const transactionCreate = jest.fn().mockResolvedValue({});
    const companyUpdate = jest.fn().mockResolvedValue({});
    database.$transaction.mockImplementation(
      async (work: (db: unknown) => Promise<void>) => {
        await work({
          transaction: { create: transactionCreate },
          company: { update: companyUpdate },
          user: { update: jest.fn().mockResolvedValue({ id: 'u1' }) },
        });
      },
    );
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(service.verifyPayment('u1', checkout)).resolves.toMatchObject({
      message: 'Payment verified and subscription activated',
    });
    expect(transactionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amount: 1000,
          companyId: 'c1',
        }) as unknown,
      }),
    );
    expect(companyUpdate).toHaveBeenCalledTimes(1);
    jest.restoreAllMocks();
  });

  it('handles a unique-reference race only after confirming company ownership', async () => {
    provider();
    database.$transaction.mockRejectedValue({ code: 'P2002' });
    database.transaction.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ companyId: 'c1' });
    await expect(
      service.verifyPayment('u1', { ...dto }),
    ).resolves.toMatchObject({ alreadyProcessed: true });
  });

  it('rejects paying less than server prices in legacy dashboard checkout', async () => {
    provider({ amount: 100 });
    await expect(
      service.verifyPayment('u1', { ...dto, amount: 1 }),
    ).rejects.toThrow('server subscription pricing');
    expect(database.$transaction).not.toHaveBeenCalled();
  });

  it('rejects unsigned mobile metadata even if the amount matches', async () => {
    provider({
      reference: 'staxis-mobile-ref',
      metadata: {
        checkout: { kind: 'staxis-mobile-subscription' },
        signature: '0'.repeat(64),
      },
    });
    await expect(
      service.verifyPayment('u1', { ...dto, reference: 'staxis-mobile-ref' }),
    ).rejects.toThrow('initialized checkout');
    expect(database.$transaction).not.toHaveBeenCalled();
  });

  it('rejects reuse of a transaction belonging to another company', async () => {
    provider();
    database.transaction.findUnique.mockResolvedValue({
      companyId: 'other-company',
    });
    await expect(service.verifyPayment('u1', { ...dto })).rejects.toThrow(
      'does not belong',
    );
  });

  it('returns idempotently for the owning company', async () => {
    provider();
    database.transaction.findUnique.mockResolvedValue({ companyId: 'c1' });
    await expect(
      service.verifyPayment('u1', { ...dto }),
    ).resolves.toMatchObject({ alreadyProcessed: true });
    expect(database.$transaction).not.toHaveBeenCalled();
  });
});
