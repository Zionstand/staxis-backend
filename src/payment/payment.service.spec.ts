import { PaymentService } from './payment.service';
import { createPaymentService } from './payment.spec-helper';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { InvoiceService } from 'src/invoice/invoice.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PORTAL_EVENTS } from 'src/portal/portal-events';
import {
  CheckoutSnapshot,
  publicTransaction,
  sameCheckoutPurchase,
} from 'src/payment/payment-snapshot.util';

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
    user: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    plan: { findMany: jest.fn() },
    transaction: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    company: { create: jest.fn(), update: jest.fn(), findUnique: jest.fn() },
    bundle: { findMany: jest.fn(), findUnique: jest.fn() },
    billingAgreement: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
    },
    invoice: { create: jest.fn(), findUnique: jest.fn() },
    paymentReceiptDelivery: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
      upsert: jest.fn(),
    },
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
  };
  let service: PaymentService;
  const invoice = {
    createInvoiceRecord: jest.fn(),
    generatePdfBase64: jest.fn(),
  };
  const mail = { sendMail: jest.fn(), sendAdminMail: jest.fn() };
  const events = { emit: jest.fn() };
  let receiptRows: Array<Record<string, unknown>>;
  let request: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    jest.resetAllMocks();
    receiptRows = [];
    process.env.PAYSTACK_SECRET_KEY = 'test-server-secret';
    process.env.FRONTEND_URL = 'https://dashboard.example.test';
    database.user.findUnique.mockResolvedValue({
      id: 'u1',
      email: 'user@example.test',
      companyId: 'c1',
      company: { id: 'c1', selectedPlans: ['p1'] },
      firstName: 'Test',
      lastName: 'User',
      username: 'test-user',
      role: 'USER',
    });
    database.transaction.findUnique.mockResolvedValue(null);
    database.transaction.findMany.mockResolvedValue([]);
    database.$queryRaw.mockResolvedValue([{ id: 'c1' }]);
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Test Company',
      selectedPlans: ['p1'],
      subscriptionType: 'monthly',
    });
    database.bundle.findMany.mockResolvedValue([]);
    database.$transaction.mockImplementation(
      async (work: (db: unknown) => Promise<unknown>) => work(database),
    );
    database.transaction.create.mockResolvedValue({ id: 'tx1' });
    database.transaction.updateMany.mockResolvedValue({ count: 1 });
    database.user.update.mockResolvedValue({ id: 'u1' });
    database.user.updateMany.mockResolvedValue({ count: 1 });
    database.company.create.mockResolvedValue({ id: 'c1' });
    database.company.update.mockResolvedValue({ id: 'c1' });
    database.billingAgreement.create.mockResolvedValue({ id: 'agreement-1' });
    database.billingAgreement.findMany.mockResolvedValue([]);
    database.billingAgreement.updateMany.mockResolvedValue({ count: 1 });
    database.billingAgreement.update.mockResolvedValue({ id: 'agreement-1' });
    database.invoice.create.mockResolvedValue({
      id: 'invoice-1',
      invoiceNumber: 1,
    });
    database.invoice.findUnique.mockResolvedValue(null);
    database.paymentReceiptDelivery.upsert.mockImplementation(
      ({ create }: { create: Record<string, unknown> }) => {
        const row = {
          id: 'receipt-1',
          attempts: 0,
          state: 'PENDING',
          ...create,
        };
        receiptRows.push(row);
        return Promise.resolve(row);
      },
    );
    database.paymentReceiptDelivery.findMany.mockImplementation(() =>
      Promise.resolve(receiptRows.filter((row) => row.state !== 'SENT')),
    );
    database.paymentReceiptDelivery.updateMany.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(receiptRows[0] ?? {}, data);
        return Promise.resolve({ count: 1 });
      },
    );
    invoice.createInvoiceRecord.mockResolvedValue({ invoiceNumber: 1 });
    invoice.generatePdfBase64.mockResolvedValue(undefined);
    database.plan.findMany.mockResolvedValue([
      {
        id: 'p1',
        name: 'Essentials',
        price: 1000,
        trackId: 't1',
        track: { title: 'Business IT Management' },
      },
    ]);
    service = createPaymentService(
      database as unknown as PrismaService,
      mail as unknown as MailService,
      invoice as unknown as InvoiceService,
      events as unknown as EventEmitter2,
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

  function savedAttempt(status = 'Pending') {
    const snapshot: CheckoutSnapshot = {
      version: 1,
      ownerUserId: 'u1',
      createdAt: '2026-10-11T10:00:00.000Z',
      authorizationUrl: 'https://checkout.paystack.com/test',
      reference: 'staxis-mobile-saved',
      amount: 1000,
      discountAmount: 0,
      subtotal: 1000,
      bundleDiscount: 0,
      cycleDiscount: 0,
      lineItems: [
        {
          planId: 'p1',
          name: 'Essentials',
          trackTitle: 'Business IT Management',
          monthlyAmount: 1000,
          periodAmount: 1000,
        },
      ],
      billingCycle: 'monthly',
      selectedPlans: ['p1'],
      mode: 'replace',
      payerEmail: 'user@example.test',
      autoRenew: true,
    };
    return {
      id: 'tx1',
      amount: 1000,
      description: 'Essentials — Monthly Subscription',
      status,
      date: new Date(snapshot.createdAt),
      paystackRef: snapshot.reference,
      type: 'subscription',
      companyId: 'c1',
      checkoutSnapshot: snapshot,
    };
  }

  it('matches retry identity independent of selected plan order and checks frozen totals', () => {
    const original = savedAttempt().checkoutSnapshot;
    const first: CheckoutSnapshot = {
      ...original,
      selectedPlans: ['p1', 'p2'],
      lineItems: [
        original.lineItems[0],
        { ...original.lineItems[0], planId: 'p2', name: 'Another plan' },
      ],
    };
    const reordered: CheckoutSnapshot = {
      ...first,
      selectedPlans: ['p2', 'p1'],
      lineItems: [{ ...first.lineItems[0], planId: 'p2' }, first.lineItems[0]],
    };
    expect(sameCheckoutPurchase(first, reordered)).toBe(true);
    expect(
      sameCheckoutPurchase(first, { ...reordered, amount: first.amount + 1 }),
    ).toBe(false);
    expect(sameCheckoutPurchase(first, { ...first, autoRenew: false })).toBe(
      false,
    );
  });

  it.each([
    ['owner', { ownerUserId: 'another-user' }],
    ['payer', { payerEmail: 'different@example.test' }],
    ['plans', { selectedPlans: ['p2'] }],
    ['cycle', { billingCycle: 'quarterly' as const }],
    ['mode', { mode: 'merge' as const }],
    ['bundle', { bundleId: 'bundle-2' }],
    ['renewal consent', { autoRenew: false }],
    ['discount', { discountAmount: 1 }],
    ['subtotal', { subtotal: 1001 }],
    ['bundle discount', { bundleDiscount: 1 }],
    ['cycle discount', { cycleDiscount: 1 }],
    [
      'line pricing',
      {
        lineItems: [
          {
            planId: 'p1',
            name: 'Essentials',
            trackTitle: 'Business IT Management',
            monthlyAmount: 1001,
            periodAmount: 1000,
          },
        ],
      },
    ],
  ])('does not equate purchases with different frozen %s', (_label, change) => {
    const snapshot = savedAttempt().checkoutSnapshot;
    expect(sameCheckoutPurchase(snapshot, { ...snapshot, ...change })).toBe(
      false,
    );
  });

  function initializeProvider() {
    let metadata: unknown;
    request.mockImplementationOnce((_url, init) => {
      const sent = JSON.parse(init?.body as string) as {
        reference: string;
        metadata: string;
      };
      metadata = JSON.parse(sent.metadata) as unknown;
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
    return () => metadata;
  }

  async function initializedRecurringAttempt() {
    let signedMetadata = '';
    request.mockImplementation((input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes('/plan/')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              status: true,
              data: {
                plan_code: 'PLN_monthly',
                amount: 100000,
                currency: 'NGN',
                interval: 'monthly',
              },
            }),
        } as Response);
      }
      const sent = JSON.parse(init?.body as string) as Record<string, unknown>;
      signedMetadata = sent.metadata as string;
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
    database.plan.findMany.mockResolvedValueOnce([
      {
        id: 'p1',
        name: 'Essentials',
        price: 1000,
        trackId: 't1',
        paystackMonthlyId: 'PLN_monthly',
        track: { title: 'Business IT Management' },
      },
    ]);
    const checkout = await service.initializePayment('u1', {
      selectedPlans: ['p1'],
      billingCycle: 'monthly',
      autoRenew: true,
    });
    const txCall = database.transaction.create.mock.calls[0] as unknown[];
    const txData = txCall[0] as {
      data: { checkoutSnapshot: CheckoutSnapshot };
    };
    const agreementCall = database.billingAgreement.create.mock
      .calls[0] as unknown[];
    const agreementData = (
      agreementCall[0] as { data: Record<string, unknown> }
    ).data;
    const attempt = {
      ...savedAttempt(),
      paystackRef: checkout.reference,
      checkoutSnapshot: txData.data.checkoutSnapshot,
    };
    database.transaction.findUnique.mockResolvedValue(attempt);
    const agreement = {
      ...agreementData,
      id: 'agreement-1',
      companyId: 'c1',
      ownerUserId: 'u1',
      customerCode: null,
      subscriptionCode: null,
      authorizationSignature: null,
      cancelRequestedAt: null,
      cancelledAt: null,
      lastPaidAt: null,
      paidThrough: new Date('2026-11-16T00:00:00.000Z'),
      nextPaymentAt: new Date('2026-11-16T00:00:00.000Z'),
    };
    database.billingAgreement.findFirst.mockResolvedValue(agreement);
    database.billingAgreement.findUnique.mockResolvedValue(agreement);
    database.transaction.create.mockClear();
    database.transaction.findMany.mockClear();
    database.$queryRaw.mockClear();
    return { checkout, attempt, agreement, signedMetadata };
  }

  function providerEventResponses(
    reference: string,
    signedMetadata: string,
    overrides: Record<string, unknown> = {},
  ) {
    request.mockImplementation((input) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes('/transaction/verify/')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              status: true,
              data: {
                status: 'success',
                reference,
                amount: 100000,
                currency: 'NGN',
                customer: {
                  email: 'user@example.test',
                  customer_code: 'CUS_1',
                },
                authorization: { signature: 'AUTH_SIG' },
                paid_at: new Date().toISOString(),
                metadata: signedMetadata,
              },
            }),
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            status: true,
            data: {
              subscription_code: 'SUB_1',
              amount: 100000,
              email_token: 'provider-private-token',
              next_payment_date: '2026-11-16T00:00:00.000Z',
              customer: { email: 'user@example.test', customer_code: 'CUS_1' },
              plan: {
                plan_code: 'PLN_monthly',
                amount: 100000,
                currency: 'NGN',
                interval: 'monthly',
              },
              authorization: { signature: 'AUTH_SIG' },
              ...overrides,
            },
          }),
      } as Response);
    });
  }

  function activeRecurringAgreement(overrides: Record<string, unknown> = {}) {
    const snapshot: CheckoutSnapshot = {
      ...savedAttempt().checkoutSnapshot,
      payerEmail: 'user@example.test',
      autoRenew: true,
    };
    return {
      id: 'agreement-1',
      companyId: 'c1',
      ownerUserId: 'u1',
      checkoutReference: snapshot.reference,
      description: 'Essentials — Monthly Subscription',
      amountMinor: 100000n,
      currency: 'NGN',
      planCode: 'PLN_monthly',
      subscriptionCode: 'SUB_1',
      customerCode: 'CUS_1',
      authorizationSignature: 'AUTH_SIG',
      checkoutSnapshot: snapshot,
      status: 'ACTIVE',
      autoRenew: true,
      cancelRequestedAt: null,
      paidThrough: new Date('2026-10-16T00:00:00.000Z'),
      nextPaymentAt: new Date('2026-10-16T00:00:00.000Z'),
      lastPaidAt: new Date('2026-10-01T00:00:00.000Z'),
      ...overrides,
    };
  }

  async function initializedAttempt(status = 'Pending') {
    const metadata = initializeProvider();
    const checkout = await service.initializePayment('u1', {
      selectedPlans: ['p1'],
      billingCycle: 'monthly',
    });
    const firstCall = database.transaction.create.mock.calls[0] as unknown[];
    const created = firstCall[0] as {
      data: { checkoutSnapshot: CheckoutSnapshot };
    };
    const attempt = {
      ...savedAttempt(status),
      paystackRef: checkout.reference,
      checkoutSnapshot: created.data.checkoutSnapshot,
    };
    database.transaction.findUnique.mockResolvedValue(attempt);
    provider({ reference: checkout.reference, metadata: metadata() });
    database.transaction.create.mockClear();
    database.transaction.findMany.mockClear();
    database.$transaction.mockClear();
    database.$queryRaw.mockClear();
    return { checkout, attempt };
  }

  it.each(['Pending', 'Hidden', 'Resolved', 'Replaced'])(
    'records older %s money without replacing a newer subscription',
    async (status) => {
      const { checkout, attempt } = await initializedAttempt(status);
      attempt.checkoutSnapshot.createdAt = '2026-10-11T10:00:00.000Z';
      attempt.checkoutSnapshot.resolution = {
        reason: 'CUSTOMER_MISTAKE',
        note: 'Keep audit',
        at: '2026-10-11T10:30:00.000Z',
        actor: { id: 'admin', firstName: 'A', lastName: 'B' },
      };
      database.transaction.findMany.mockResolvedValue([
        {
          paystackRef: 'newer-ref',
          date: new Date('2026-10-11T12:00:00Z'),
          checkoutSnapshot: {
            ...attempt.checkoutSnapshot,
            reference: 'newer-ref',
            createdAt: '2026-10-11T11:00:00.000Z',
          },
        },
      ]);
      await expect(
        service.verifyPayment('u1', checkout),
      ).resolves.toMatchObject({
        requiresReview: true,
        message:
          'Payment received and saved for review. Your newer subscription is unchanged.',
      });
      expect(database.company.update).not.toHaveBeenCalled();
      expect(database.user.update).not.toHaveBeenCalled();
      expect(database.transaction.updateMany).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          data: expect.objectContaining({ status: 'Paid' }) as unknown,
        }),
      );
      expect(database.transaction.updateMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          data: expect.objectContaining({
            checkoutSnapshot: expect.objectContaining({
              requiresReview: true,
              reviewedAgainstReference: 'newer-ref',
              resolution: attempt.checkoutSnapshot.resolution,
            }) as unknown,
          }) as unknown,
        }),
      );
      expect(database.paymentReceiptDelivery.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            payload: expect.objectContaining({
              nextBilling: null,
              requiresReview: true,
            }) as unknown,
          }) as unknown,
        }),
      );
      expect(mail.sendMail).not.toHaveBeenCalled();
      expect(events.emit).toHaveBeenCalledTimes(1);
      expect(events.emit).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          message:
            'Payment received and saved for review. Your newer subscription is unchanged.',
        }),
      );
      expect(database.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        database.transaction.findMany.mock.invocationCallOrder[0],
      );
      expect(
        database.transaction.findMany.mock.invocationCallOrder[0],
      ).toBeLessThan(
        database.transaction.updateMany.mock.invocationCallOrder[0],
      );
    },
  );

  it('activates a newer checkout after an older Paid checkout', async () => {
    const { checkout, attempt } = await initializedAttempt();
    attempt.checkoutSnapshot.createdAt = '2026-10-11T11:00:00.000Z';
    database.transaction.findMany.mockResolvedValue([
      {
        paystackRef: 'older-ref',
        date: new Date('2026-10-11T12:00:00Z'),
        checkoutSnapshot: {
          ...attempt.checkoutSnapshot,
          reference: 'older-ref',
          createdAt: '2026-10-11T10:00:00.000Z',
        },
      },
    ]);
    await expect(service.verifyPayment('u1', checkout)).resolves.toMatchObject({
      requiresReview: false,
    });
    expect(database.company.update).toHaveBeenCalledTimes(1);
  });

  it('marks an older matching unpaid checkout Replaced after the winner activates', async () => {
    const { checkout, attempt } = await initializedAttempt();
    attempt.checkoutSnapshot.createdAt = '2026-10-11T11:00:00.000Z';
    const retry = {
      ...attempt,
      id: 'older-retry',
      status: 'Hidden',
      date: new Date('2026-10-11T10:00:00.000Z'),
      paystackRef: 'older-retry-ref',
      checkoutSnapshot: {
        ...attempt.checkoutSnapshot,
        reference: 'older-retry-ref',
        createdAt: '2026-10-11T10:00:00.000Z',
        hiddenAt: '2026-10-11T10:05:00.000Z',
        hiddenBy: 'u1',
      },
    };
    database.transaction.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([retry]);

    await expect(service.verifyPayment('u1', checkout)).resolves.toMatchObject({
      requiresReview: false,
    });

    expect(database.transaction.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          companyId: 'c1',
          paystackRef: { not: checkout.reference },
          status: { in: ['Pending', 'Hidden', 'Failed'] },
        },
      }),
    );
    expect(database.transaction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: retry.id, status: 'Hidden' },
        data: expect.objectContaining({
          status: 'Replaced',
          checkoutSnapshot: expect.objectContaining({
            reference: retry.paystackRef,
            hiddenAt: retry.checkoutSnapshot.hiddenAt,
            hiddenBy: retry.checkoutSnapshot.hiddenBy,
            replacement: expect.objectContaining({
              byReference: checkout.reference,
            }) as unknown,
          }) as unknown,
        }) as unknown,
      }) as unknown,
    );
    expect(database.billingAgreement.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          checkoutReference: retry.paystackRef,
          status: 'PENDING',
          subscriptionCode: null,
        },
        data: expect.objectContaining({
          cancelRequestedAt: expect.any(Date) as unknown,
          nextRetryAt: expect.any(Date) as unknown,
        }) as unknown,
      }) as unknown,
    );
  });

  it('does not replace an equal-amount checkout for a different plan', async () => {
    const { checkout, attempt } = await initializedAttempt();
    attempt.checkoutSnapshot.createdAt = '2026-10-11T11:00:00.000Z';
    const differentPlan = {
      ...attempt,
      id: 'different-plan',
      status: 'Pending',
      date: new Date('2026-10-11T10:00:00.000Z'),
      paystackRef: 'different-plan-ref',
      checkoutSnapshot: {
        ...attempt.checkoutSnapshot,
        reference: 'different-plan-ref',
        createdAt: '2026-10-11T10:00:00.000Z',
        selectedPlans: ['p2'],
        lineItems: [{ ...attempt.checkoutSnapshot.lineItems[0], planId: 'p2' }],
      },
    };
    database.transaction.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([differentPlan]);

    await service.verifyPayment('u1', checkout);

    expect(database.transaction.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: differentPlan.id, status: 'Pending' },
        data: expect.objectContaining({ status: 'Replaced' }) as unknown,
      }) as unknown,
    );
  });

  it('leaves an administratively noted failed checkout untouched', async () => {
    const { checkout, attempt } = await initializedAttempt();
    attempt.checkoutSnapshot.createdAt = '2026-10-11T11:00:00.000Z';
    const adminClosed = {
      ...attempt,
      id: 'admin-closed',
      status: 'Failed',
      paystackRef: 'admin-closed-ref',
      checkoutSnapshot: {
        ...attempt.checkoutSnapshot,
        reference: 'admin-closed-ref',
        createdAt: '2026-10-11T10:00:00.000Z',
        resolution: {
          reason: 'CUSTOMER_MISTAKE' as const,
          note: 'Retain administrative decision',
          at: '2026-10-11T10:30:00.000Z',
          actor: { id: 'admin', firstName: 'A', lastName: 'B' },
        },
      },
    };
    database.transaction.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([adminClosed]);

    await service.verifyPayment('u1', checkout);

    expect(database.transaction.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: adminClosed.id, status: 'Failed' },
        data: expect.objectContaining({ status: 'Replaced' }) as unknown,
      }) as unknown,
    );
  });

  it('uses the ledger date for a legacy Paid subscription without a saved checkout', async () => {
    const { checkout, attempt } = await initializedAttempt();
    attempt.checkoutSnapshot.createdAt = '2026-10-11T10:00:00.000Z';
    database.transaction.findMany.mockResolvedValue([
      {
        paystackRef: 'legacy-newer',
        date: new Date('2026-10-11T11:00:00Z'),
        checkoutSnapshot: null,
      },
    ]);
    await expect(service.verifyPayment('u1', checkout)).resolves.toMatchObject({
      requiresReview: true,
    });
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it('ignores unapplied Paid review rows when deciding the current entitlement', async () => {
    const { checkout } = await initializedAttempt();
    database.transaction.findMany.mockResolvedValue([
      {
        paystackRef: 'legacy-under-review',
        date: new Date('2099-01-01'),
        checkoutSnapshot: {
          version: 0,
          requiresReview: true,
          reviewReason: 'OLDER_CHECKOUT_AFTER_NEWER_PAYMENT',
          reviewedAgainstReference: 'previous-subscription',
          reviewDetectedAt: '2026-10-11T12:00:00.000Z',
        },
      },
    ]);
    await expect(service.verifyPayment('u1', checkout)).resolves.toMatchObject({
      requiresReview: false,
    });
    expect(database.company.update).toHaveBeenCalledTimes(1);
  });

  it('rejects a legacy reference without a saved checkout binding', async () => {
    provider({ created_at: '2026-10-11T10:00:00.000Z' });
    database.transaction.findMany.mockResolvedValue([
      {
        paystackRef: 'newer-legacy',
        date: new Date('2026-10-11T11:00:00Z'),
        checkoutSnapshot: null,
      },
    ]);
    await expect(service.verifyPayment('u1', { ...dto })).rejects.toThrow(
      'Saved checkout not found',
    );
    expect(database.transaction.create).not.toHaveBeenCalled();
    expect(database.transaction.updateMany).not.toHaveBeenCalled();
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it('recomputes merge plans from the current company under its row lock', async () => {
    provider();
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Company',
      selectedPlans: ['p2'],
    });
    database.plan.findMany.mockImplementation(
      (query: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          [
            { id: 'p1', name: 'Essentials', price: 1000, trackId: 't1' },
            { id: 'p2', name: 'Analytics', price: 2000, trackId: 't2' },
          ].filter((plan) => query.where.id.in.includes(plan.id)),
        ),
    );
    await expect(
      service.verifyPayment('u1', { ...dto, mode: 'merge' }),
    ).rejects.toThrow('Saved checkout not found');
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it('sees a newer payment committed while waiting for the company row lock', async () => {
    const { checkout, attempt } = await initializedAttempt();
    attempt.checkoutSnapshot.createdAt = '2026-10-11T10:00:00.000Z';
    database.$queryRaw.mockImplementationOnce(() => {
      database.transaction.findMany.mockResolvedValue([
        {
          paystackRef: 'committed-while-waiting',
          date: new Date('2026-10-11T11:00:00Z'),
          checkoutSnapshot: {
            ...attempt.checkoutSnapshot,
            createdAt: '2026-10-11T11:00:00.000Z',
          },
        },
      ]);
      return Promise.resolve([{ id: 'c1' }]);
    });
    await expect(service.verifyPayment('u1', checkout)).resolves.toMatchObject({
      requiresReview: true,
    });
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it('returns the review outcome on retry and limits customer audit projections', async () => {
    const attempt = savedAttempt('Paid');
    const review = {
      requiresReview: true as const,
      reviewReason: 'OLDER_CHECKOUT_AFTER_NEWER_PAYMENT' as const,
      reviewedAgainstReference: 'newer-ref',
      reviewDetectedAt: '2026-10-11T12:00:00.000Z',
    };
    Object.assign(attempt.checkoutSnapshot, review);
    database.transaction.findUnique.mockResolvedValue(attempt);
    provider({ reference: attempt.paystackRef });
    await expect(
      service.verifyPayment('u1', { ...dto, reference: attempt.paystackRef }),
    ).resolves.toMatchObject({ alreadyProcessed: true, requiresReview: true });
    const customer = publicTransaction(attempt, 'u1');
    expect(customer.requiresReview).toBe(true);
    expect(customer).not.toHaveProperty('reviewedAgainstReference');
    expect(customer).not.toHaveProperty('reviewReason');
    expect(customer).not.toHaveProperty('checkoutSnapshot');
    expect(publicTransaction(attempt)).toMatchObject(review);
    try {
      await service.getPendingPayment('u1', attempt.paystackRef);
      throw new Error('Expected paid conflict');
    } catch (error) {
      expect(
        (error as { getResponse: () => unknown }).getResponse(),
      ).toMatchObject({ code: 'PAYMENT_ALREADY_PAID', requiresReview: true });
    }
  });

  it('initializes using server prices and both period and bundle discounts', async () => {
    database.plan.findMany.mockResolvedValue([
      {
        id: 'p2',
        name: 'Professional',
        price: 2000,
        trackId: 't2',
        track: { title: 'Digital Systems Management' },
      },
      {
        id: 'p1',
        name: 'Essentials',
        price: 1000,
        trackId: 't1',
        track: { title: 'Business IT Management' },
      },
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
      subtotal: 9000,
      bundleDiscount: 675,
      cycleDiscount: 450,
      lineItems: [
        {
          planId: 'p1',
          name: 'Essentials',
          trackTitle: 'Business IT Management',
          monthlyAmount: 1000,
          periodAmount: 3000,
        },
        {
          planId: 'p2',
          name: 'Professional',
          trackTitle: 'Digital Systems Management',
          monthlyAmount: 2000,
          periodAmount: 6000,
        },
      ],
      mode: 'replace',
    });
    expect(database.transaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'Pending',
        companyId: 'c1',
        amount: 7875,
        checkoutSnapshot: expect.objectContaining({
          ownerUserId: 'u1',
          authorizationUrl: 'https://checkout.paystack.com/test',
          subtotal: 9000,
        }) as unknown,
      }) as unknown,
    });
    expect(database.company.update).not.toHaveBeenCalled();
    expect(database.user.update).not.toHaveBeenCalled();
  });

  it('does not return an older retry checkout when a later matching payment already settled', async () => {
    const winner = savedAttempt('Paid');
    winner.paystackRef = 'winner-ref';
    winner.checkoutSnapshot.reference = 'winner-ref';
    winner.checkoutSnapshot.createdAt = '2099-10-11T11:00:00.000Z';
    database.transaction.findMany.mockResolvedValue([winner]);
    database.plan.findMany.mockResolvedValueOnce([
      {
        id: 'p1',
        name: 'Essentials',
        price: 1000,
        trackId: 't1',
        paystackMonthlyId: 'PLN_monthly',
        track: { title: 'Business IT Management' },
      },
    ]);
    request.mockImplementation((input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes('/plan/')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              status: true,
              data: {
                plan_code: 'PLN_monthly',
                amount: 100000,
                currency: 'NGN',
                interval: 'monthly',
              },
            }),
        } as Response);
      }
      const sent = JSON.parse(init?.body as string) as {
        reference: string;
      };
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
        selectedPlans: ['p1'],
        billingCycle: 'monthly',
        autoRenew: true,
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CHECKOUT_CLOSED' }) as unknown,
    });

    expect(database.$queryRaw).toHaveBeenCalledTimes(1);
    expect(database.transaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'Replaced',
        checkoutSnapshot: expect.objectContaining({
          replacement: expect.objectContaining({
            byReference: 'winner-ref',
          }) as unknown,
        }) as unknown,
      }) as unknown,
    });
    expect(database.billingAgreement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'PENDING',
        cancelRequestedAt: expect.any(Date) as unknown,
        nextRetryAt: expect.any(Date) as unknown,
        checkoutSnapshot: expect.objectContaining({
          replacement: expect.objectContaining({
            byReference: 'winner-ref',
          }) as unknown,
        }) as unknown,
      }) as unknown,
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

  it('settles only a signed checkout that was persisted before verification', async () => {
    const { checkout } = await initializedAttempt();
    await expect(service.verifyPayment('u1', checkout)).resolves.toMatchObject({
      message: 'Payment verified and subscription activated',
    });
    expect(database.transaction.create).not.toHaveBeenCalled();
    expect(database.transaction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'Paid',
          amount: 1000,
        }) as unknown,
      }),
    );
    expect(database.paymentReceiptDelivery.upsert).toHaveBeenCalled();
    expect(database.company.update).toHaveBeenCalledTimes(1);
  });

  it('tells the portal about a company only on the payment that first verifies it', async () => {
    const portalCalls = () =>
      (events.emit.mock.calls as unknown[][]).filter(
        ([name]) => name === PORTAL_EVENTS.COMPANY_PAID,
      );
    const first = await initializedAttempt();
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Test Company',
      selectedPlans: ['p1'],
      subscriptionType: 'monthly',
      paymentVerified: false,
    });
    await service.verifyPayment('u1', first.checkout);
    expect(portalCalls()).toEqual([
      [PORTAL_EVENTS.COMPANY_PAID, { companyId: 'c1' }],
    ]);

    events.emit.mockClear();
    const renewal = await initializedAttempt();
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Test Company',
      selectedPlans: ['p1'],
      subscriptionType: 'monthly',
      paymentVerified: true,
    });
    await service.verifyPayment('u1', renewal.checkout);
    expect(portalCalls()).toEqual([]);
  });

  it('handles a unique-reference race only after confirming company ownership', async () => {
    const { checkout, attempt } = await initializedAttempt();
    database.$transaction.mockRejectedValueOnce({ code: 'P2002' });
    database.transaction.findUnique
      .mockResolvedValueOnce(attempt)
      .mockResolvedValueOnce(attempt)
      .mockResolvedValueOnce({ ...attempt, status: 'Paid' });
    await expect(service.verifyPayment('u1', checkout)).resolves.toMatchObject({
      alreadyProcessed: true,
    });
    expect(database.paymentReceiptDelivery.upsert).toHaveBeenCalled();
  });

  it('uses the saved checkout amount instead of a caller supplied amount', async () => {
    const { checkout } = await initializedAttempt();
    await expect(
      service.verifyPayment('u1', { ...checkout, amount: 1 }),
    ).resolves.toMatchObject({
      message: 'Payment verified and subscription activated',
    });
    expect(database.transaction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amount: 1000 }) as unknown,
      }),
    );
  });

  it('rejects unsigned mobile metadata even if the amount matches', async () => {
    const { checkout } = await initializedAttempt();
    provider({
      reference: checkout.reference,
      metadata: {
        checkout: { kind: 'staxis-mobile-subscription' },
        signature: '0'.repeat(64),
      },
    });
    await expect(service.verifyPayment('u1', checkout)).rejects.toThrow(
      'initialized checkout',
    );
    expect(database.$transaction).not.toHaveBeenCalled();
  });

  it('rejects caller supplied subscription details without a saved checkout binding', async () => {
    provider();
    await expect(service.verifyPayment('u1', { ...dto })).rejects.toThrow(
      'Saved checkout not found',
    );
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it('records a verified worker payment for review if its owner moved companies', async () => {
    const { checkout, attempt } = await initializedAttempt();
    database.user.findUnique.mockResolvedValue({
      id: 'u1',
      email: 'user@example.test',
      firstName: 'Test',
      companyId: 'new-company',
      company: { id: 'new-company', selectedPlans: [] },
    });
    database.transaction.findUnique.mockResolvedValue(attempt);

    await expect(
      service.reconcileReference(checkout.reference),
    ).resolves.toMatchObject({
      requiresReview: true,
      alreadyProcessed: false,
    });

    expect(database.transaction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ companyId: 'c1' }) as unknown,
        data: expect.objectContaining({ status: 'Paid' }) as unknown,
      }),
    );
    expect(database.company.update).not.toHaveBeenCalled();
    expect(database.invoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          companyId: 'c1',
          nextBilling: null,
        }) as unknown,
      }),
    );
  });

  it('initializes renewal only for an eligible single-plan monthly selection after validating its Paystack plan', async () => {
    request.mockImplementation((input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes('/plan/')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              status: true,
              data: {
                plan_code: 'PLN_monthly',
                amount: 100000,
                currency: 'NGN',
                interval: 'monthly',
              },
            }),
        } as Response);
      }
      const sent = JSON.parse(init?.body as string) as Record<string, unknown>;
      expect(sent.plan).toBe('PLN_monthly');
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
    database.plan.findMany.mockResolvedValueOnce([
      {
        id: 'p1',
        name: 'Essentials',
        price: 1000,
        trackId: 't1',
        paystackMonthlyId: 'PLN_monthly',
        track: { title: 'Business IT Management' },
      },
    ]);
    const result = await service.initializePayment('u1', {
      selectedPlans: ['p1'],
      billingCycle: 'monthly',
      autoRenew: true,
    });
    expect(result).toMatchObject({ autoRenew: true });
    expect(database.billingAgreement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        checkoutReference: result.reference,
        amountMinor: 100000n,
        planCode: 'PLN_monthly',
        status: 'PENDING',
        autoRenew: true,
      }) as unknown,
    });
  });

  it('binds the initial renewal only after matching the signed invoice, provider plan, customer, and authorization', async () => {
    const { checkout, signedMetadata } = await initializedRecurringAttempt();
    providerEventResponses(checkout.reference, signedMetadata);

    await expect(
      service.reconcileSubscriptionEvent({
        eventType: 'invoice.update',
        reference: checkout.reference,
        invoiceCode: 'INV_1',
        subscriptionCode: 'SUB_1',
        customerCode: 'CUS_1',
      }),
    ).resolves.toMatchObject({
      requiresReview: false,
      message: 'Payment verified and subscription activated',
    });

    expect(database.billingAgreement.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          subscriptionCode: 'SUB_1',
          customerCode: 'CUS_1',
          authorizationSignature: 'AUTH_SIG',
          status: 'ACTIVE',
          lastPaidAt: expect.any(Date) as unknown,
        }) as unknown,
      }),
    );
    expect(database.company.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paystackSubCode: 'SUB_1' }) as unknown,
      }),
    );
  });

  it('retains an old provider agreement for cancellation before replacing the active purchase', async () => {
    const { checkout } = await initializedAttempt();
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Company',
      selectedPlans: ['p1'],
      subscriptionType: 'monthly',
      amount: 1000,
      paystackSubCode: 'SUB_OLD',
      paystackCustomerCode: 'CUS_OLD',
    });
    await service.reconcileReference(checkout.reference);
    expect(database.billingAgreement.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { subscriptionCode: 'SUB_OLD' },
        update: {},
        create: expect.objectContaining({
          companyId: 'c1',
          subscriptionCode: 'SUB_OLD',
          customerCode: 'CUS_OLD',
          status: 'ACTIVE',
          autoRenew: true,
        }) as unknown,
      }),
    );
    expect(database.company.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paystackSubCode: null }) as unknown,
      }),
    );
  });

  it('grants the successfully paid initial period even when future renewal was cancelled before binding', async () => {
    const { checkout, agreement, signedMetadata } =
      await initializedRecurringAttempt();
    database.billingAgreement.findUnique.mockResolvedValue({
      ...agreement,
      cancelRequestedAt: new Date(),
    });
    providerEventResponses(checkout.reference, signedMetadata);
    await expect(
      service.reconcileReference(checkout.reference),
    ).resolves.toMatchObject({ requiresReview: false });
    expect(database.company.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paymentVerified: true }) as unknown,
      }),
    );
    expect(database.paymentReceiptDelivery.upsert).toHaveBeenCalled();
  });

  it('does not replace the provider binding when a newer selection commits before initial binding', async () => {
    const { checkout, signedMetadata } = await initializedRecurringAttempt();
    providerEventResponses(checkout.reference, signedMetadata);
    database.company.findUnique
      .mockResolvedValueOnce({
        id: 'c1',
        name: 'Company',
        selectedPlans: ['p1'],
        subscriptionType: 'monthly',
      })
      .mockResolvedValueOnce({
        id: 'c1',
        name: 'Company',
        selectedPlans: ['p2'],
        subscriptionType: 'monthly',
        paystackSubCode: 'SUB_NEW',
      });
    await expect(
      service.reconcileSubscriptionEvent({
        eventType: 'invoice.update',
        reference: checkout.reference,
        invoiceCode: 'INV_1',
        subscriptionCode: 'SUB_1',
        customerCode: 'CUS_1',
      }),
    ).resolves.toMatchObject({ requiresReview: true });
    expect(database.billingAgreement.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          subscriptionCode: 'SUB_1',
          status: 'REVIEW',
        }) as unknown,
      }),
    );
    expect(database.company.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paystackSubCode: 'SUB_1' }) as unknown,
      }),
    );
    expect(database.billingAgreement.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          cancelRequestedAt: expect.any(Date) as unknown,
        }) as unknown,
      }),
    );
  });

  it('rejects a signed initial invoice routed to a different provider plan', async () => {
    const { checkout, signedMetadata } = await initializedRecurringAttempt();
    providerEventResponses(checkout.reference, signedMetadata, {
      plan: {
        plan_code: 'PLN_OTHER',
        amount: 100000,
        currency: 'NGN',
        interval: 'monthly',
      },
    });

    await expect(
      service.reconcileSubscriptionEvent({
        eventType: 'invoice.update',
        reference: checkout.reference,
        invoiceCode: 'INV_1',
        subscriptionCode: 'SUB_1',
        customerCode: 'CUS_1',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'PAYMENT_MISMATCH',
      }) as unknown,
    });
    expect(database.transaction.updateMany).not.toHaveBeenCalled();
  });

  it('advances a valid renewal once and creates its invoice and durable receipt together', async () => {
    const agreement = activeRecurringAgreement();
    const reference = 'renewal-ref-1';
    const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    const periodStart = new Date(
      periodEnd.getTime() - 30 * 24 * 60 * 60 * 1000,
    );
    database.billingAgreement.findFirst.mockResolvedValue(agreement);
    database.billingAgreement.findUnique.mockResolvedValue(agreement);
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Test Company',
      selectedPlans: ['p1'],
      nextBilling: agreement.paidThrough,
    });
    providerEventResponses(reference, '');

    await expect(
      service.reconcileSubscriptionEvent({
        eventType: 'invoice.update',
        reference,
        invoiceCode: 'INV_RENEWAL_1',
        subscriptionCode: 'SUB_1',
        customerCode: 'CUS_1',
        periodStart: periodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
      }),
    ).resolves.toMatchObject({
      alreadyProcessed: false,
      requiresReview: false,
    });

    expect(database.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paystackRef: reference,
          status: 'Paid',
        }) as unknown,
      }),
    );
    expect(database.invoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paystackRef: reference }) as unknown,
      }),
    );
    expect(database.paymentReceiptDelivery.upsert).toHaveBeenCalled();
    expect(database.company.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ nextBilling: periodEnd }) as unknown,
      }),
    );
  });

  const day = 24 * 60 * 60 * 1000;

  it('keeps the remaining days when the same plans are renewed early', async () => {
    const { checkout } = await initializedAttempt();
    const nextBilling = new Date(Date.now() + 10 * day);
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Test Company',
      status: 'ACTIVE',
      paymentVerified: true,
      selectedPlans: ['p1'],
      nextBilling,
    });
    await service.verifyPayment('u1', checkout);
    const expected = new Date(nextBilling);
    expected.setDate(expected.getDate() + 30);
    const withDate = expect.objectContaining({
      data: expect.objectContaining({ nextBilling: expected }) as unknown,
    }) as unknown;
    expect(database.company.update).toHaveBeenCalledWith(withDate);
    expect(database.invoice.create).toHaveBeenCalledWith(withDate);
    expect(receiptRows[0].payload).toMatchObject({
      nextBilling: expected.toISOString(),
    });
  });

  it('starts a new period today when the plans change', async () => {
    const { checkout } = await initializedAttempt();
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Test Company',
      status: 'ACTIVE',
      paymentVerified: true,
      selectedPlans: ['other-plan'],
      nextBilling: new Date(Date.now() + 200 * day),
    });
    await service.verifyPayment('u1', checkout);
    const [[update]] = database.company.update.mock.calls as Array<
      [{ data: { nextBilling: Date } }]
    >;
    expect(update.data.nextBilling.getTime()).toBeLessThan(
      Date.now() + 31 * day,
    );
  });

  // 10 days is a normal early renewal; 100 is an annual period with time left.
  it.each([10, 100])(
    'keeps %i carried-over days on top of an automatic renewal',
    async (carried) => {
      const periodStart = new Date();
      const periodEnd = new Date(periodStart.getTime() + 30 * day);
      const nextBilling = new Date(periodStart.getTime() + carried * day);
      const agreement = activeRecurringAgreement({
        paidThrough: nextBilling,
        nextPaymentAt: periodStart,
      });
      database.billingAgreement.findFirst.mockResolvedValue(agreement);
      database.billingAgreement.findUnique.mockResolvedValue(agreement);
      database.company.findUnique.mockResolvedValue({
        id: 'c1',
        name: 'Test Company',
        selectedPlans: ['p1'],
        nextBilling,
      });
      providerEventResponses('renewal-carried', '');
      await expect(
        service.reconcileSubscriptionEvent({
          eventType: 'invoice.update',
          reference: 'renewal-carried',
          invoiceCode: 'INV_CARRIED',
          subscriptionCode: 'SUB_1',
          customerCode: 'CUS_1',
          periodStart: periodStart.toISOString(),
          periodEnd: periodEnd.toISOString(),
        }),
      ).resolves.toMatchObject({ requiresReview: false });
      expect(database.company.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            nextBilling: new Date(periodEnd.getTime() + carried * day),
          }) as unknown,
        }),
      );
    },
  );

  it('repairs the invoice and receipt for an already-paid renewal without reactivating it', async () => {
    const agreement = activeRecurringAgreement();
    const reference = 'renewal-duplicate';
    const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    const periodStart = new Date(
      periodEnd.getTime() - 30 * 24 * 60 * 60 * 1000,
    );
    database.billingAgreement.findFirst.mockResolvedValue(agreement);
    database.billingAgreement.findUnique.mockResolvedValue(agreement);
    database.transaction.findUnique.mockResolvedValue({
      id: 'paid-renewal',
      companyId: 'c1',
      paystackRef: reference,
      status: 'Paid',
      amount: 1000,
      date: new Date(),
      checkoutSnapshot: agreement.checkoutSnapshot,
    });
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Test Company',
      selectedPlans: ['p1'],
      nextBilling: agreement.paidThrough,
    });
    providerEventResponses(reference, '');

    await expect(
      service.reconcileSubscriptionEvent({
        eventType: 'invoice.update',
        reference,
        invoiceCode: 'INV_RENEWAL_DUP',
        subscriptionCode: 'SUB_1',
        customerCode: 'CUS_1',
        periodStart: periodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
      }),
    ).resolves.toMatchObject({ alreadyProcessed: true });

    expect(database.invoice.create).toHaveBeenCalled();
    expect(database.paymentReceiptDelivery.upsert).toHaveBeenCalled();
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it('records out-of-order renewal money for review without rewinding or extending access', async () => {
    const futurePaidThrough = new Date(Date.now() + 25 * 24 * 60 * 60 * 1000);
    const agreement = activeRecurringAgreement({
      paidThrough: futurePaidThrough,
      nextPaymentAt: futurePaidThrough,
    });
    const reference = 'renewal-out-of-order';
    const periodEnd = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000);
    const periodStart = new Date(
      periodEnd.getTime() - 30 * 24 * 60 * 60 * 1000,
    );
    database.billingAgreement.findFirst.mockResolvedValue(agreement);
    database.billingAgreement.findUnique.mockResolvedValue(agreement);
    database.company.findUnique.mockResolvedValue({
      id: 'c1',
      name: 'Test Company',
      selectedPlans: ['p1'],
      nextBilling: futurePaidThrough,
    });
    providerEventResponses(reference, '');

    await expect(
      service.reconcileSubscriptionEvent({
        eventType: 'invoice.update',
        reference,
        invoiceCode: 'INV_RENEWAL_OLD',
        subscriptionCode: 'SUB_1',
        customerCode: 'CUS_1',
        periodStart: periodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
      }),
    ).resolves.toMatchObject({ requiresReview: true });

    expect(database.company.update).not.toHaveBeenCalled();
    expect(database.billingAgreement.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'REVIEW' }) as unknown,
      }),
    );
  });

  it('does not attach recurring billing to monthly multi-plan selections', async () => {
    database.plan.findMany.mockResolvedValueOnce([
      {
        id: 'p1',
        name: 'Essentials',
        price: 1000,
        trackId: 't1',
        paystackMonthlyId: 'PLN_monthly',
        track: { title: 'Business IT Management' },
      },
      {
        id: 'p2',
        name: 'Professional',
        price: 2000,
        trackId: 't2',
        paystackMonthlyId: 'PLN_second',
        track: { title: 'Digital Systems Management' },
      },
    ]);
    initializeProvider();
    await service.initializePayment('u1', {
      selectedPlans: ['p1', 'p2'],
      billingCycle: 'monthly',
      autoRenew: true,
    });
    expect(database.billingAgreement.create).not.toHaveBeenCalled();
  });

  it.each([
    {
      billingCycle: 'monthly',
      amount: 2500,
      subtotal: 3000,
      discountAmount: 500,
    },
    {
      billingCycle: 'annually',
      amount: 27000,
      subtotal: 36000,
      discountAmount: 9000,
    },
  ])('prices a selected bundle once for $billingCycle', async (expected) => {
    database.plan.findMany.mockResolvedValueOnce([
      {
        id: 'p1',
        name: 'Essentials',
        price: 1000,
        trackId: 't1',
        track: { title: 'A' },
      },
      {
        id: 'p2',
        name: 'Professional',
        price: 2000,
        trackId: 't2',
        track: { title: 'B' },
      },
    ]);
    database.bundle.findUnique.mockResolvedValue({
      bundlePrice: 2500,
      plans: [{ planId: 'p1' }, { planId: 'p2' }],
    });
    initializeProvider();

    const checkout = await service.initializePayment('u1', {
      selectedPlans: ['p1', 'p2'],
      billingCycle: expected.billingCycle as 'monthly' | 'annually',
      bundleId: 'bundle-1',
    });

    expect(checkout).toMatchObject(expected);
  });

  it('identifies the active provider renewal independently of newer unpaid checkouts', async () => {
    database.user.findUnique.mockResolvedValue({ companyId: 'c1' });
    database.company.findUnique.mockResolvedValue({
      paystackSubCode: 'SUB_ACTIVE',
    });
    database.billingAgreement.findMany.mockResolvedValue([
      {
        id: 'unpaid',
        status: 'PENDING',
        subscriptionCode: null,
        autoRenew: true,
      },
      {
        id: 'active',
        status: 'ACTIVE',
        subscriptionCode: 'SUB_ACTIVE',
        autoRenew: true,
      },
    ]);
    const result = await service.getRenewalAgreements('u1');
    expect(
      result.agreements
        .filter((agreement) => agreement.isCurrent)
        .map((agreement) => agreement.id),
    ).toEqual(['active']);
    expect(JSON.stringify(result)).not.toContain('SUB_ACTIVE');
  });

  it('returns owned renewal agreements without provider tokens and keeps failed cancellation pending', async () => {
    database.user.findUnique.mockResolvedValue({ companyId: 'c1' });
    database.billingAgreement.findMany.mockResolvedValue([
      {
        id: 'agreement-1',
        companyId: 'c1',
        ownerUserId: 'u1',
        status: 'ACTIVE',
        autoRenew: true,
        cancelRequestedAt: null,
        subscriptionCode: 'SUB_1',
        emailToken: 'private-token',
        paidThrough: new Date('2026-11-16'),
        nextPaymentAt: new Date('2026-11-16'),
        description: 'Essentials — Monthly Subscription',
      },
    ]);
    database.billingAgreement.findFirst.mockResolvedValue({
      id: 'agreement-1',
      companyId: 'c1',
      ownerUserId: 'u1',
      status: 'ACTIVE',
      autoRenew: true,
      cancelRequestedAt: null,
      subscriptionCode: 'SUB_1',
      customerCode: 'CUS_1',
      paidThrough: new Date('2026-11-16'),
      nextPaymentAt: new Date('2026-11-16'),
      description: 'Essentials — Monthly Subscription',
    });
    await expect(service.getRenewalAgreements('u1')).resolves.toMatchObject({
      agreements: [{ id: 'agreement-1', canCancel: true, autoRenew: true }],
    });
    const result = await service.cancelRenewal('u1', 'agreement-1');
    expect(result).toMatchObject({
      cancellationPending: true,
      autoRenew: true,
    });
    expect(database.billingAgreement.updateMany).toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('private-token');
  });

  it('marks renewal stopped only after Paystack confirms disabling the exact subscription', async () => {
    const agreement = {
      id: 'agreement-1',
      companyId: 'c1',
      ownerUserId: 'u1',
      status: 'ACTIVE',
      autoRenew: true,
      cancelRequestedAt: null,
      subscriptionCode: 'SUB_1',
      customerCode: 'CUS_1',
      paidThrough: new Date('2026-11-16'),
      nextPaymentAt: new Date('2026-11-16'),
      description: 'Essentials — Monthly Subscription',
    };
    database.user.findUnique.mockResolvedValue({ companyId: 'c1' });
    database.billingAgreement.findFirst.mockResolvedValue(agreement);
    database.billingAgreement.findUnique.mockResolvedValue({
      ...agreement,
      status: 'CANCELLED',
      autoRenew: false,
      cancelRequestedAt: new Date(),
      cancelledAt: new Date(),
    });
    let disableBody: Record<string, unknown> | undefined;
    request.mockImplementation((input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.endsWith('/subscription/disable')) {
        disableBody = JSON.parse(init?.body as string) as Record<
          string,
          unknown
        >;
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ status: true, data: {} }),
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            status: true,
            data: {
              subscription_code: 'SUB_1',
              email_token: 'provider-private-token',
              customer: { customer_code: 'CUS_1' },
            },
          }),
      } as Response);
    });

    const result = await service.cancelRenewal('u1', 'agreement-1');

    expect(result).toMatchObject({ status: 'CANCELLED', autoRenew: false });
    expect(disableBody).toEqual({
      code: 'SUB_1',
      token: 'provider-private-token',
    });
    expect(database.billingAgreement.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'CANCELLED',
          autoRenew: false,
        }) as unknown,
      }),
    );
    expect(JSON.stringify(result)).not.toContain('provider-private-token');
  });

  it('rejects reuse of a transaction belonging to another company', async () => {
    provider();
    const attempt = { ...savedAttempt('Paid'), companyId: 'other-company' };
    database.transaction.findUnique.mockResolvedValue(attempt);
    await expect(service.verifyPayment('u1', { ...dto })).rejects.toThrow(
      'Saved checkout not found',
    );
  });

  it('returns idempotently for the owning company', async () => {
    const attempt = savedAttempt('Paid');
    provider({ reference: attempt.paystackRef });
    database.transaction.findUnique.mockResolvedValue(attempt);
    await expect(
      service.verifyPayment('u1', { ...dto, reference: attempt.paystackRef }),
    ).resolves.toMatchObject({ alreadyProcessed: true });
    expect(database.invoice.create).toHaveBeenCalled();
    expect(database.paymentReceiptDelivery.upsert).toHaveBeenCalled();
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it('creates a company placeholder without granting entitlement or onboarding', async () => {
    database.user.findUnique.mockResolvedValue({
      id: 'u1',
      companyId: null,
      email: 'user@example.test',
      firstName: 'Test',
      lastName: 'User',
      username: 'test-user',
    });
    initializeProvider();
    await service.initializePayment('u1', {
      selectedPlans: ['p1'],
      billingCycle: 'monthly',
    });
    expect(database.company.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amount: 0,
        selectedPlans: [],
        paymentVerified: false,
        status: 'ACTIVE',
      }) as unknown,
    });
    expect(database.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'u1', companyId: null },
      data: { companyId: 'c1' },
    });
    expect(database.user.update).not.toHaveBeenCalled();
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it.each(['Pending', 'Hidden', 'Resolved', 'Replaced'])(
    'settles %s only after verification and retains its reference and audit',
    async (status) => {
      const { checkout, attempt } = await initializedAttempt(status);
      attempt.checkoutSnapshot.resolution = {
        reason: 'CUSTOMER_MISTAKE',
        note: 'Original selection was a mistake',
        at: '2026-10-11T11:00:00.000Z',
        actor: { id: 'admin-1', firstName: 'Ada', lastName: 'Admin' },
      };
      await expect(
        service.verifyPayment('u1', checkout),
      ).resolves.toMatchObject({
        message: 'Payment verified and subscription activated',
      });
      expect(database.transaction.create).not.toHaveBeenCalled();
      expect(database.transaction.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'tx1',
          companyId: 'c1',
          status: {
            in: ['Pending', 'Hidden', 'Resolved', 'Failed', 'Replaced'],
          },
        },
        data: expect.objectContaining({
          status: 'Paid',
          paystackRef: checkout.reference,
          amount: 1000,
        }) as unknown,
      });
      const updateCall = database.transaction.updateMany.mock
        .calls[0] as unknown[];
      const update = updateCall[0] as { data: Record<string, unknown> };
      expect(update.data.checkoutSnapshot).toBeUndefined();
      expect(database.company.update).toHaveBeenCalledTimes(1);
    },
  );

  it('uses frozen plan names and prices for invoices after catalogue changes', async () => {
    const { checkout } = await initializedAttempt();
    database.plan.findMany.mockResolvedValue([
      { id: 'p1', name: 'Renamed plan', price: 9000, trackId: 't1' },
    ]);
    await service.verifyPayment('u1', checkout);
    expect(database.paymentReceiptDelivery.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          payload: expect.objectContaining({
            planNames: ['Essentials'],
            planPrices: [{ name: 'Essentials', price: 1000 }],
            total: 1000,
          }) as unknown,
        }) as unknown,
      }),
    );
    expect(invoice.generatePdfBase64).not.toHaveBeenCalled();
  });

  it('does not activate entitlement when another verifier wins the conditional update', async () => {
    const { checkout, attempt } = await initializedAttempt();
    database.transaction.updateMany.mockResolvedValue({ count: 0 });
    database.transaction.findUnique
      .mockResolvedValueOnce(attempt)
      .mockResolvedValueOnce({ ...attempt, status: 'Paid' });
    await expect(service.verifyPayment('u1', checkout)).resolves.toMatchObject({
      alreadyProcessed: true,
    });
    expect(database.company.update).not.toHaveBeenCalled();
    expect(database.user.update).not.toHaveBeenCalled();
    expect(invoice.createInvoiceRecord).not.toHaveBeenCalled();
  });

  it('keeps Replaced status when provider verification still reports failure', async () => {
    const { checkout } = await initializedAttempt('Replaced');
    provider({ status: 'failed' });

    await expect(service.verifyPayment('u1', checkout)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'PAYMENT_NOT_SUCCESSFUL',
      }) as unknown,
    });
    expect(database.transaction.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'Failed' },
      }) as unknown,
    );
  });

  it('does not mistake an unsettled unique-reference conflict for a paid transaction', async () => {
    provider();
    await expect(service.verifyPayment('u1', { ...dto })).rejects.toThrow(
      'Saved checkout not found',
    );
  });

  it('restores a pending checkout only for its initiating user in the same company', async () => {
    const attempt = savedAttempt();
    database.transaction.findUnique.mockResolvedValue(attempt);
    await expect(
      service.getPendingPayment('u1', attempt.paystackRef),
    ).resolves.toMatchObject({
      authorizationUrl: 'https://checkout.paystack.com/test',
      canResume: true,
      lineItems: attempt.checkoutSnapshot.lineItems,
    });
    await expect(
      service.getPendingPayment('coworker', attempt.paystackRef),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CHECKOUT_NOT_FOUND',
      }) as unknown,
    });
    database.user.findUnique.mockResolvedValue({
      companyId: 'another-company',
    });
    await expect(
      service.getPendingPayment('u1', attempt.paystackRef),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CHECKOUT_NOT_FOUND',
      }) as unknown,
    });
  });

  it.each(['Hidden', 'Resolved', 'Paid'])(
    'blocks restoring %s checkout with a stable error code',
    async (status) => {
      const attempt = savedAttempt(status);
      database.transaction.findUnique.mockResolvedValue(attempt);
      await expect(
        service.getPendingPayment('u1', attempt.paystackRef),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: status === 'Paid' ? 'PAYMENT_ALREADY_PAID' : 'CHECKOUT_CLOSED',
        }) as unknown,
      });
    },
  );

  it('removes a pending payment from customer lists while retaining the audit reference', async () => {
    const attempt = savedAttempt();
    database.transaction.findUnique.mockResolvedValue(attempt);
    await service.hidePendingPayment('u1', attempt.paystackRef);
    expect(database.transaction.updateMany).toHaveBeenCalledWith({
      where: { id: 'tx1', status: 'Pending' },
      data: {
        status: 'Hidden',
        checkoutSnapshot: expect.objectContaining({
          reference: attempt.paystackRef,
          hiddenBy: 'u1',
          hiddenAt: expect.any(String) as unknown,
        }) as unknown,
      },
    });
    expect(database.company.update).not.toHaveBeenCalled();
  });

  it.each(['USER', 'MODERATOR'])(
    'rejects resolution by unauthorized %s without modifying a payment',
    async (role) => {
      database.user.findUnique.mockResolvedValue({
        role: role === 'USER' ? 'USER' : 'ADMIN',
        admin: { position: role },
      });
      await expect(
        service.resolvePendingPayment('actor', 'staxis-mobile-saved', {
          reason: 'FAILED',
          note: 'Customer reported failure',
        }),
      ).rejects.toThrow('Administrator permission');
      expect(database.transaction.updateMany).not.toHaveBeenCalled();
    },
  );

  it('records administrator resolution intent with actor, time and reason without exposing checkout URL', async () => {
    const attempt = savedAttempt('Hidden');
    database.transaction.findUnique.mockResolvedValue(attempt);
    database.user.findUnique.mockResolvedValue({
      id: 'admin-1',
      role: 'ADMIN',
      admin: { position: 'SUPER_ADMIN' },
      firstName: 'Ada',
      lastName: 'Admin',
    });
    const resolved = await service.resolvePendingPayment(
      'admin-1',
      attempt.paystackRef,
      { reason: 'FAILED', note: '  Customer reported failure  ' },
    );
    expect(resolved).toMatchObject({
      status: 'Resolved',
      paystackRef: attempt.paystackRef,
      resolutionReason: 'FAILED',
      resolutionNote: 'Customer reported failure',
      resolvedBy: { id: 'admin-1', firstName: 'Ada', lastName: 'Admin' },
      canResume: false,
    });
    expect(resolved.resolvedAt).toEqual(expect.any(String));
    expect(resolved).not.toHaveProperty('checkoutSnapshot');
    expect(resolved).not.toHaveProperty('authorizationUrl');
    expect(request).not.toHaveBeenCalled();
    expect(database.company.update).not.toHaveBeenCalled();
  });
});
