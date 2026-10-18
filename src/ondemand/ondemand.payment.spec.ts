import { BadRequestException, ConflictException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Prisma } from 'generated/prisma/client';
import type { PrismaService } from 'src/prisma/prisma.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PaymentRateLimitGuard } from 'src/paystack/payment-rate-limit.guard';
import { OndemandController } from './ondemand.controller';
import { OndemandService } from './ondemand.service';

jest.mock('src/paystack/paystack-client', () => ({
  initializePaystack: jest.fn((payload: { reference: string }) =>
    Promise.resolve({
      reference: payload.reference,
      authorizationUrl: 'https://checkout.paystack.com/checkout-code',
    }),
  ),
  verifyPaystack: jest.fn(),
}));
jest.mock('src/notification/notification.service', () => ({
  NotificationService: class {},
}));
jest.mock('src/paystack/receipt-delivery', () => ({
  processReceiptDeliveries: jest.fn().mockResolvedValue(undefined),
}));

import {
  initializePaystack,
  verifyPaystack,
} from 'src/paystack/paystack-client';

describe('On-demand payment binding', () => {
  const order = {
    id: 'order-1',
    orderNumber: 17,
    status: 'PENDING_PAYMENT',
    total: 1500,
    publicToken: 'guest-token',
    userId: null,
    companyId: null,
    guestName: 'Ada Lovelace',
    guestEmail: 'ada@example.test',
    guestPhone: '+2348000000000',
    guestCompany: 'Analytical Engines',
    items: [
      {
        name: 'Security review',
        unitPrice: 1000,
        quantity: 1,
        lineTotal: 1000,
      },
      { name: 'Hardening', unitPrice: 250, quantity: 2, lineTotal: 500 },
    ],
  };

  let prisma: PrismaService;
  let mocks: Record<string, jest.Mock>;
  let billing: {
    provisionAccount: jest.Mock;
    sendAdminAlert: jest.Mock;
    frontendUrl: string;
  };
  let notifications: { create: jest.Mock };
  let service: OndemandService;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.FRONTEND_URL = 'https://app.example.test';
    mocks = {
      orderFindUnique: jest.fn().mockResolvedValue(order),
      attemptCreate: jest
        .fn()
        .mockImplementation((input: { data: unknown }) => input.data),
      attemptFindUnique: jest.fn(),
      attemptUpdate: jest.fn(),
      attemptUpdateMany: jest.fn().mockResolvedValue({ count: 1 }),
      userFindUnique: jest.fn(),
      userFindMany: jest.fn().mockResolvedValue([]),
      provisionAccount: jest.fn().mockResolvedValue({
        userId: 'user-1',
        companyId: 'company-1',
        isNewAccount: true,
      }),
      sendAdminAlert: jest.fn(),
      notificationCreate: jest.fn(),
      transactionMock: jest.fn(),
      transactionFindUnique: jest.fn(),
    };
    const mockPrisma = {
      serviceOrder: { findUnique: mocks.orderFindUnique },
      serviceRequest: { findUnique: jest.fn() },
      user: { findUnique: mocks.userFindUnique, findMany: mocks.userFindMany },
      paymentAttempt: {
        create: mocks.attemptCreate,
        findUnique: mocks.attemptFindUnique,
        update: mocks.attemptUpdate,
        updateMany: mocks.attemptUpdateMany,
      },
      transaction: { findUnique: mocks.transactionFindUnique },
      $transaction: mocks.transactionMock,
    };
    prisma = mockPrisma as unknown as PrismaService;
    billing = {
      provisionAccount: mocks.provisionAccount,
      sendAdminAlert: mocks.sendAdminAlert,
      frontendUrl: 'https://app.example.test',
    };
    notifications = { create: mocks.notificationCreate };
    service = new OndemandService(
      prisma,
      billing as never,
      notifications as never,
    );
  });

  it('persists a server-bound guest order attempt before returning the hosted checkout URL', async () => {
    const result = await service.initializeOrderByToken('guest-token');

    expect(result).toMatchObject({
      reference: expect.any(String) as unknown,
      authorizationUrl: 'https://checkout.paystack.com/checkout-code',
      amount: 1500,
      currency: 'NGN',
    });
    expect(mocks.attemptCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        reference: result.reference,
        kind: 'order',
        resourceId: 'order-1',
        payerEmail: 'ada@example.test',
        amountMinor: 150000n,
        currency: 'NGN',
        status: 'Pending',
        snapshot: expect.objectContaining({
          total: 1500,
          items: order.items,
        }) as unknown,
      }) as unknown,
    });
    expect(initializePaystack).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'ada@example.test',
        amount: 150000,
        currency: 'NGN',
        reference: result.reference,
        callback_url: 'https://app.example.test/on-demand/track/guest-token',
      }),
    );
    expect(mocks.attemptCreate.mock.invocationCallOrder[0]).toBeLessThan(
      (initializePaystack as jest.Mock).mock.invocationCallOrder[0],
    );
    expect(mocks.attemptUpdateMany).toHaveBeenCalledWith({
      where: { reference: result.reference, status: 'Pending' },
      data: { authorizationUrl: 'https://checkout.paystack.com/checkout-code' },
    });
  });

  it('does not return a checkout URL if settlement replaces the attempt while initialization is in flight', async () => {
    mocks.attemptUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.initializeOrderByToken('guest-token'),
    ).rejects.toMatchObject({
      response: { code: 'PAYMENT_ATTEMPT_CLOSED' },
    } as unknown as ConflictException);
    expect(mocks.attemptUpdateMany).toHaveBeenNthCalledWith(1, {
      where: {
        reference: expect.stringMatching(/^staxis-ondemand-/) as unknown,
        status: 'Pending',
      },
      data: { authorizationUrl: 'https://checkout.paystack.com/checkout-code' },
    });
    expect(mocks.attemptUpdateMany).toHaveBeenNthCalledWith(2, {
      where: {
        reference: expect.stringMatching(/^staxis-ondemand-/) as unknown,
        status: 'Pending',
      },
      data: { status: 'Failed', reviewReason: 'INITIALIZATION_FAILED' },
    });
    expect(mocks.attemptUpdate).not.toHaveBeenCalled();
  });

  it('rejects a provider payer mismatch without provisioning or settling the bound purchase', async () => {
    mocks.attemptFindUnique.mockResolvedValue({
      reference: 'bound-ref',
      kind: 'order',
      resourceId: 'order-1',
      payerEmail: 'ada@example.test',
      amountMinor: 150000n,
      currency: 'NGN',
      status: 'Pending',
      requiresReview: false,
      transactionId: null,
      snapshot: { total: 1500, items: order.items },
    });
    (verifyPaystack as jest.Mock).mockResolvedValue({
      status: 'success',
      reference: 'bound-ref',
      amount: 150000,
      currency: 'NGN',
      customer: { email: 'someone-else@example.test' },
    });

    await expect(service.reconcilePayment('bound-ref')).rejects.toMatchObject({
      response: { code: 'PAYMENT_MISMATCH' },
    } as unknown as BadRequestException);
    expect(billing.provisionAccount).not.toHaveBeenCalled();
    expect(mocks.transactionMock).not.toHaveBeenCalled();
  });

  it('rejects a reference bound to a different order before asking Paystack to verify it', async () => {
    mocks.attemptFindUnique.mockResolvedValue({
      reference: 'other-order-ref',
      kind: 'order',
      resourceId: 'order-elsewhere',
      payerEmail: 'ada@example.test',
      amountMinor: 150000n,
      currency: 'NGN',
    });
    await expect(
      service.payOrderByToken('guest-token', 'other-order-ref'),
    ).rejects.toMatchObject({
      response: { code: 'PAYMENT_MISMATCH' },
    } as unknown as BadRequestException);
    expect(verifyPaystack).not.toHaveBeenCalled();
    expect(mocks.transactionMock).not.toHaveBeenCalled();
  });

  it.each([
    ['amount', { amount: 149999, currency: 'NGN' }],
    ['currency', { amount: 150000, currency: 'USD' }],
  ])(
    'rejects provider %s mismatches against the frozen attempt',
    async (_label, payment) => {
      mocks.attemptFindUnique.mockResolvedValue({
        reference: 'bound-ref',
        kind: 'order',
        resourceId: 'order-1',
        payerEmail: 'ada@example.test',
        amountMinor: 150000n,
        currency: 'NGN',
        status: 'Pending',
        transactionId: null,
      });
      (verifyPaystack as jest.Mock).mockResolvedValue({
        status: 'success',
        reference: 'bound-ref',
        ...payment,
        customer: { email: 'ada@example.test' },
      });
      await expect(service.reconcilePayment('bound-ref')).rejects.toMatchObject(
        {
          response: { code: 'PAYMENT_MISMATCH' },
        } as unknown as BadRequestException,
      );
      expect(mocks.attemptUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            reference: 'bound-ref',
            status: { in: ['Pending', 'Failed'] },
          },
          data: expect.objectContaining({
            status: 'Failed',
            requiresReview: true,
          }) as unknown,
        }),
      );
      expect(mocks.transactionMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['cancelled purchase', { status: 'CANCELLED' }, 'RESOURCE_CANCELLED'],
    [
      'already paid purchase with a different successful ref',
      { status: 'PAID' },
      'RESOURCE_PAID',
    ],
    [
      'purchase transferred to another company',
      { status: 'PENDING_PAYMENT', companyId: 'other-company' },
      'RESOURCE_OWNER_CHANGED',
    ],
  ])(
    'records a late successful attempt for review without reactivating a %s',
    async (_case, changes, expectedReason) => {
      const cancelledOrder = { ...order, ...changes };
      const attempt = {
        reference: 'bound-ref',
        kind: 'order',
        resourceId: 'order-1',
        payerEmail: 'ada@example.test',
        payerName: 'Ada Lovelace',
        payerPhone: null,
        amountMinor: 150000n,
        currency: 'NGN',
        status: 'Pending',
        requiresReview: false,
        transactionId: null,
        ownerUserId: null,
        companyId: null,
        description: 'On-Demand: Security review, Hardening',
        snapshot: {
          total: 1500,
          items: order.items,
          orderNumber: 17,
          publicToken: 'guest-token',
          userId: null,
          companyId: null,
          contact: {
            name: 'Ada Lovelace',
            email: 'ada@example.test',
            phone: null,
            companyName: 'Analytical Engines',
          },
        },
      };
      mocks.attemptFindUnique.mockResolvedValue(attempt);
      (verifyPaystack as jest.Mock).mockResolvedValue({
        status: 'success',
        reference: 'bound-ref',
        amount: 150000,
        currency: 'NGN',
        customer: { email: 'ada@example.test' },
      });
      const tx = {
        $queryRaw: jest.fn(),
        paymentAttempt: {
          findUnique: jest.fn().mockResolvedValue(attempt),
          update: jest.fn().mockResolvedValue(undefined),
        },
        transaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest
            .fn()
            .mockResolvedValue({ id: 'transaction-1', companyId: 'company-1' }),
        },
        serviceOrder: {
          findUnique: jest.fn().mockResolvedValue(cancelledOrder),
          update: jest.fn(),
        },
        invoice: {
          findUnique: jest.fn().mockResolvedValue(null),
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest
            .fn()
            .mockResolvedValue({ id: 'invoice-1', invoiceNumber: 18 }),
        },
        paymentReceiptDelivery: { upsert: jest.fn() },
      };
      mocks.transactionMock.mockImplementation(
        (callback: (arg: unknown) => Promise<unknown>) => callback(tx),
      );

      await expect(
        service.reconcilePayment('bound-ref'),
      ).resolves.toMatchObject({
        alreadyProcessed: false,
        requiresReview: true,
      });
      expect(tx.serviceOrder.update).not.toHaveBeenCalled();
      expect(tx.transaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          paystackRef: 'bound-ref',
          status: 'Paid',
        }) as unknown,
      });
      expect(tx.invoice.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          paystackRef: 'bound-ref',
          status: 'PAID',
        }) as unknown,
      });
      expect(tx.paymentAttempt.update).toHaveBeenCalledWith({
        where: { reference: 'bound-ref' },
        data: expect.objectContaining({
          status: 'Paid',
          requiresReview: true,
          reviewReason: expectedReason,
        }) as unknown,
      });
      expect(tx.paymentReceiptDelivery.upsert).toHaveBeenCalled();
    },
  );

  it('repairs an invoice for an already recorded same-reference payment without duplicating its ledger row', async () => {
    const paidOrder = {
      ...order,
      status: 'PAID',
      paystackRef: 'bound-ref',
      companyId: 'company-1',
    };
    const transaction = {
      id: 'transaction-1',
      companyId: 'company-1',
      type: 'one_time',
      amount: 1500,
    };
    const attempt = {
      reference: 'bound-ref',
      kind: 'order',
      resourceId: 'order-1',
      payerEmail: 'ada@example.test',
      payerName: 'Ada Lovelace',
      payerPhone: null,
      amountMinor: 150000n,
      currency: 'NGN',
      status: 'Paid',
      requiresReview: false,
      transactionId: null,
      ownerUserId: null,
      companyId: 'company-1',
      description: 'On-Demand: Security review, Hardening',
      snapshot: {
        total: 1500,
        items: order.items,
        orderNumber: 17,
        publicToken: 'guest-token',
        userId: null,
        companyId: 'company-1',
        contact: {
          name: 'Ada Lovelace',
          email: 'ada@example.test',
          phone: null,
          companyName: 'Analytical Engines',
        },
      },
    };
    mocks.attemptFindUnique.mockResolvedValue(attempt);
    mocks.transactionFindUnique.mockResolvedValue(transaction);
    (verifyPaystack as jest.Mock).mockResolvedValue({
      status: 'success',
      reference: 'bound-ref',
      amount: 150000,
      currency: 'NGN',
      customer: { email: 'ada@example.test' },
    });
    const tx = {
      $queryRaw: jest.fn(),
      paymentAttempt: {
        findUnique: jest.fn().mockResolvedValue(attempt),
        update: jest.fn(),
      },
      transaction: {
        findUnique: jest.fn().mockResolvedValue(transaction),
        create: jest.fn(),
      },
      serviceOrder: {
        findUnique: jest.fn().mockResolvedValue(paidOrder),
        update: jest.fn(),
      },
      invoice: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn(),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'invoice-1', invoiceNumber: 19 }),
      },
      paymentReceiptDelivery: { upsert: jest.fn() },
    };
    mocks.transactionMock.mockImplementation(
      (callback: (arg: unknown) => Promise<unknown>) => callback(tx),
    );

    await expect(service.reconcilePayment('bound-ref')).resolves.toMatchObject({
      alreadyProcessed: true,
    });
    expect(tx.transaction.create).not.toHaveBeenCalled();
    expect(tx.invoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        serviceOrderId: 'order-1',
        paystackRef: 'bound-ref',
        status: 'PAID',
      }) as unknown,
    });
    expect(tx.paymentAttempt.update).toHaveBeenCalledWith({
      where: { reference: 'bound-ref' },
      data: expect.objectContaining({
        transactionId: 'transaction-1',
        status: 'Paid',
      }) as unknown,
    });
    expect(tx.paymentReceiptDelivery.upsert).toHaveBeenCalled();
  });

  it('replaces only older exact-snapshot unpaid retries after the winning purchase settles', async () => {
    const createdAt = new Date('2026-10-17T10:00:00.000Z');
    const attempt = {
      reference: 'winner-ref',
      kind: 'order',
      resourceId: 'order-1',
      payerEmail: 'ada@example.test',
      payerName: 'Ada Lovelace',
      payerPhone: null,
      amountMinor: 150000n,
      currency: 'NGN',
      status: 'Pending',
      requiresReview: false,
      resolution: null,
      transactionId: null,
      ownerUserId: 'user-1',
      companyId: 'company-1',
      description: 'On-Demand: Security review, Hardening',
      createdAt,
      snapshot: {
        total: 1500,
        items: order.items,
        orderNumber: 17,
        userId: 'user-1',
        companyId: 'company-1',
        contact: { name: 'Ada Lovelace', email: 'ada@example.test' },
      },
    };
    const older = {
      ...attempt,
      reference: 'older-ref',
      status: 'Failed',
      createdAt: new Date(createdAt.getTime() - 1000),
    };
    const casLost = { ...older, reference: 'cas-lost-ref' };
    const siblings = [
      older,
      casLost,
      { ...older, reference: 'other-resource', resourceId: 'elsewhere' },
      { ...older, reference: 'other-owner', ownerUserId: 'elsewhere' },
      { ...older, reference: 'other-company', companyId: 'elsewhere' },
      {
        ...older,
        reference: 'other-payer',
        payerEmail: 'elsewhere@example.test',
      },
      { ...older, reference: 'other-price', amountMinor: 140000n },
      {
        ...older,
        reference: 'other-snapshot',
        snapshot: { ...older.snapshot, items: [] },
      },
      {
        ...older,
        reference: 'newer',
        createdAt: new Date(createdAt.getTime() + 1000),
      },
      { ...older, reference: 'paid', status: 'Paid' },
      { ...older, reference: 'resolved', resolution: { actor: 'admin' } },
    ];
    mocks.attemptFindUnique.mockResolvedValue(attempt);
    (verifyPaystack as jest.Mock).mockResolvedValue({
      status: 'success',
      reference: 'winner-ref',
      amount: 150000,
      currency: 'NGN',
      customer: { email: 'ada@example.test' },
    });
    // One sibling closes; the other changes concurrently and loses its compare-and-set.
    const updateMany = jest
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const tx = {
      $queryRaw: jest.fn(),
      paymentAttempt: {
        findUnique: jest.fn().mockResolvedValue(attempt),
        update: jest.fn(),
        findMany: jest.fn().mockResolvedValue(siblings),
        updateMany,
      },
      transaction: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'transaction-1', companyId: 'company-1' }),
      },
      serviceOrder: {
        findUnique: jest.fn().mockResolvedValue({
          ...order,
          userId: 'user-1',
          companyId: 'company-1',
        }),
        update: jest.fn().mockResolvedValue({
          ...order,
          status: 'PAID',
          userId: 'user-1',
          companyId: 'company-1',
        }),
      },
      invoice: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'invoice-1', invoiceNumber: 18 }),
      },
      paymentReceiptDelivery: { upsert: jest.fn() },
    };
    mocks.transactionMock.mockImplementation(
      (callback: (database: unknown) => Promise<unknown>) => callback(tx),
    );

    await expect(service.reconcilePayment('winner-ref')).resolves.toMatchObject(
      {
        alreadyProcessed: false,
        requiresReview: false,
      },
    );
    expect(tx.paymentAttempt.findMany).toHaveBeenCalledWith({
      where: {
        kind: 'order',
        resourceId: 'order-1',
        ownerUserId: 'user-1',
        companyId: 'company-1',
        payerEmail: 'ada@example.test',
        amountMinor: 150000n,
        currency: 'NGN',
        status: { in: ['Pending', 'Failed'] },
        requiresReview: false,
        resolution: { equals: Prisma.DbNull },
        createdAt: { lt: createdAt },
      },
    });
    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        reference: 'older-ref',
        status: 'Failed',
        requiresReview: false,
        resolution: { equals: Prisma.DbNull },
      },
      data: expect.objectContaining({
        status: 'Replaced',
        reviewReason: null,
        resolution: expect.objectContaining({
          replacedBy: 'winner-ref',
        }) as unknown,
      }) as unknown,
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        reference: 'cas-lost-ref',
        status: 'Failed',
        requiresReview: false,
        resolution: { equals: Prisma.DbNull },
      },
      data: expect.objectContaining({ status: 'Replaced' }) as unknown,
    });
  });

  it('does not let a provider failure overwrite a Replaced retry', async () => {
    mocks.attemptFindUnique.mockResolvedValue({
      reference: 'older-ref',
      kind: 'order',
      resourceId: 'order-1',
      payerEmail: 'ada@example.test',
      amountMinor: 150000n,
      currency: 'NGN',
      status: 'Replaced',
    });
    (verifyPaystack as jest.Mock).mockResolvedValue({ status: 'failed' });

    await expect(service.reconcilePayment('older-ref')).rejects.toMatchObject({
      response: { code: 'PAYMENT_NOT_SUCCESSFUL' },
    } as unknown as BadRequestException);
    expect(mocks.attemptUpdateMany).toHaveBeenCalledWith({
      where: { reference: 'older-ref', status: { in: ['Pending', 'Failed'] } },
      data: { status: 'Failed' },
    });
  });

  it('records a late successful Replaced retry for review without fulfilling the purchase twice', async () => {
    const attempt = {
      reference: 'older-ref',
      kind: 'order',
      resourceId: 'order-1',
      payerEmail: 'ada@example.test',
      payerName: 'Ada Lovelace',
      payerPhone: null,
      amountMinor: 150000n,
      currency: 'NGN',
      status: 'Replaced',
      requiresReview: false,
      transactionId: null,
      ownerUserId: 'user-1',
      companyId: 'company-1',
      resolution: {
        replacedBy: 'winner-ref',
        reason: 'DUPLICATE_CHECKOUT_REPLACED',
      },
      description: 'On-Demand: Security review, Hardening',
      snapshot: {
        total: 1500,
        items: order.items,
        orderNumber: 17,
        publicToken: 'guest-token',
        userId: 'user-1',
        companyId: 'company-1',
        contact: { name: 'Ada Lovelace', email: 'ada@example.test' },
      },
    };
    mocks.attemptFindUnique.mockResolvedValue(attempt);
    (verifyPaystack as jest.Mock).mockResolvedValue({
      status: 'success',
      reference: 'older-ref',
      amount: 150000,
      currency: 'NGN',
      customer: { email: 'ada@example.test' },
    });
    const tx = {
      $queryRaw: jest.fn(),
      paymentAttempt: {
        findUnique: jest.fn().mockResolvedValue(attempt),
        update: jest.fn(),
      },
      transaction: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'late-transaction',
          companyId: 'company-1',
        }),
      },
      serviceOrder: {
        findUnique: jest.fn().mockResolvedValue({
          ...order,
          status: 'PAID',
          paystackRef: 'winner-ref',
          userId: 'user-1',
          companyId: 'company-1',
        }),
        update: jest.fn(),
      },
      invoice: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'late-invoice', invoiceNumber: 19 }),
      },
      paymentReceiptDelivery: { upsert: jest.fn() },
    };
    mocks.transactionMock.mockImplementation(
      (callback: (database: unknown) => Promise<unknown>) => callback(tx),
    );

    await expect(service.reconcilePayment('older-ref')).resolves.toMatchObject({
      alreadyProcessed: false,
      requiresReview: true,
    });
    expect(tx.transaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        paystackRef: 'older-ref',
        status: 'Paid',
      }) as unknown,
    });
    expect(tx.serviceOrder.update).not.toHaveBeenCalled();
    expect(tx.paymentAttempt.update).toHaveBeenCalledWith({
      where: { reference: 'older-ref' },
      data: expect.objectContaining({
        status: 'Paid',
        requiresReview: true,
        reviewReason: 'RESOURCE_PAID',
        resolution: expect.objectContaining({
          replacedBy: 'winner-ref',
        }) as unknown,
      }) as unknown,
    });
  });

  it('attaches payment initialization and rate-limit guards to guest and authenticated payment routes', () => {
    const guardsFor = (method: string): unknown =>
      Reflect.getMetadata(
        GUARDS_METADATA,
        Reflect.get(OndemandController.prototype, method) as object,
      ) as unknown;
    expect(guardsFor('initializeOrderByToken')).toEqual([
      PaymentRateLimitGuard,
    ]);
    expect(guardsFor('payGuestOrder')).toEqual([PaymentRateLimitGuard]);
    expect(guardsFor('initializeMyOrder')).toEqual([
      JwtAuthGuard,
      PaymentRateLimitGuard,
    ]);
    expect(guardsFor('payOrder')).toEqual([
      JwtAuthGuard,
      PaymentRateLimitGuard,
    ]);
  });

  it.each([1500, 1800])(
    'settles an invoiced request against its frozen quote when the current total is %s',
    async (currentTotal) => {
      const request = {
        ...order,
        id: 'request-1',
        status: 'INVOICED',
        quotedAmount: currentTotal,
        summary: 'Security work',
        requestNumber: 8,
        userId: 'user-1',
        companyId: 'company-1',
      };
      const attempt = {
        reference: 'quote-ref',
        kind: 'request',
        resourceId: request.id,
        payerEmail: 'ada@example.test',
        payerName: 'Ada',
        payerPhone: null,
        amountMinor: 150000n,
        currency: 'NGN',
        status: 'Pending',
        requiresReview: false,
        transactionId: null,
        ownerUserId: 'user-1',
        companyId: 'company-1',
        description: 'On-Demand: Security work',
        snapshot: {
          quotedAmount: 1500,
          items: order.items,
          userId: 'user-1',
          companyId: 'company-1',
          publicToken: 'quote-token',
          contact: { name: 'Ada', email: 'ada@example.test' },
        },
      };
      mocks.attemptFindUnique.mockResolvedValue(attempt);
      (verifyPaystack as jest.Mock).mockResolvedValue({
        status: 'success',
        reference: 'quote-ref',
        amount: 150000,
        currency: 'NGN',
        customer: { email: 'ada@example.test' },
      });
      const tx = {
        $queryRaw: jest.fn(),
        paymentAttempt: {
          findUnique: jest.fn().mockResolvedValue(attempt),
          update: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        transaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'quote-payment' }),
        },
        serviceRequest: {
          findUnique: jest.fn().mockResolvedValue(request),
          update: jest.fn().mockResolvedValue({ ...request, status: 'PAID' }),
        },
        invoice: {
          findFirst: jest.fn().mockResolvedValue({ id: 'sent-invoice' }),
          update: jest.fn().mockResolvedValue({ invoiceNumber: 12 }),
          create: jest.fn().mockResolvedValue({ invoiceNumber: 13 }),
        },
        paymentReceiptDelivery: { upsert: jest.fn() },
      };
      mocks.transactionMock.mockImplementation(
        (callback: (database: unknown) => Promise<unknown>) => callback(tx),
      );
      await expect(
        service.reconcilePayment('quote-ref'),
      ).resolves.toMatchObject({ requiresReview: currentTotal !== 1500 });
      expect(tx.transaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          amount: 1500,
          paystackRef: 'quote-ref',
          status: 'Paid',
        }) as unknown,
      });
      if (currentTotal === 1500) {
        expect(tx.serviceRequest.update).toHaveBeenCalledTimes(1);
        expect(tx.invoice.update).toHaveBeenCalledWith({
          where: { id: 'sent-invoice' },
          data: expect.objectContaining({
            status: 'PAID',
            paystackRef: 'quote-ref',
          }) as unknown,
        });
        expect(tx.invoice.create).not.toHaveBeenCalled();
      } else {
        expect(tx.serviceRequest.update).not.toHaveBeenCalled();
        expect(tx.invoice.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            serviceRequestId: request.id,
            total: 1500,
            paystackRef: 'quote-ref',
          }) as unknown,
        });
      }
      expect(tx.paymentReceiptDelivery.upsert).toHaveBeenCalledTimes(1);
    },
  );

  it('does not report a financial commit if the invoice write fails inside settlement', async () => {
    const attempt = {
      reference: 'bound-ref',
      kind: 'order',
      resourceId: 'order-1',
      payerEmail: 'ada@example.test',
      payerName: 'Ada Lovelace',
      payerPhone: null,
      amountMinor: 150000n,
      currency: 'NGN',
      status: 'Pending',
      requiresReview: false,
      transactionId: null,
      ownerUserId: 'user-1',
      companyId: 'company-1',
      description: 'On-Demand: Security review, Hardening',
      snapshot: {
        total: 1500,
        items: order.items,
        orderNumber: 17,
        publicToken: 'guest-token',
        userId: 'user-1',
        companyId: 'company-1',
        contact: {
          name: 'Ada Lovelace',
          email: 'ada@example.test',
          phone: null,
          companyName: 'Analytical Engines',
        },
      },
    };
    mocks.attemptFindUnique.mockResolvedValue(attempt);
    (verifyPaystack as jest.Mock).mockResolvedValue({
      status: 'success',
      reference: 'bound-ref',
      amount: 150000,
      currency: 'NGN',
      customer: { email: 'ada@example.test' },
    });
    const tx = {
      $queryRaw: jest.fn(),
      paymentAttempt: {
        findUnique: jest.fn().mockResolvedValue(attempt),
        update: jest.fn(),
      },
      transaction: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'transaction-1' }),
      },
      serviceOrder: {
        findUnique: jest.fn().mockResolvedValue({
          ...order,
          userId: 'user-1',
          companyId: 'company-1',
        }),
        update: jest.fn().mockResolvedValue({ ...order, status: 'PAID' }),
      },
      invoice: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn(),
        create: jest.fn().mockRejectedValue(new Error('invoice-write-failed')),
      },
      paymentReceiptDelivery: { upsert: jest.fn() },
    };
    mocks.transactionMock.mockImplementation(
      (callback: (arg: unknown) => Promise<unknown>) => callback(tx),
    );

    await expect(service.reconcilePayment('bound-ref')).rejects.toThrow(
      'invoice-write-failed',
    );
    expect(tx.transaction.create).toHaveBeenCalled();
    expect(tx.paymentAttempt.update).not.toHaveBeenCalled();
    expect(tx.paymentReceiptDelivery.upsert).not.toHaveBeenCalled();
  });
});
