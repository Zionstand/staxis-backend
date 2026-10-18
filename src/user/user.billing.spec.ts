import { UserService } from './user.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { CheckoutSnapshot } from 'src/payment/payment-snapshot.util';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

describe('billing history visibility', () => {
  const database = {
    user: { findUnique: jest.fn() },
    transaction: {
      findMany: jest.fn(),
      count: jest.fn(),
      aggregate: jest.fn(),
    },
    ticket: { count: jest.fn() },
  };
  const service = new UserService(database as unknown as PrismaService);
  const snapshot: CheckoutSnapshot = {
    version: 1,
    ownerUserId: 'user-1',
    createdAt: '2026-10-11T10:00:00.000Z',
    authorizationUrl: 'https://checkout.paystack.com/private-checkout',
    reference: 'staxis-mobile-1',
    amount: 1000,
    discountAmount: 0,
    subtotal: 1000,
    bundleDiscount: 0,
    cycleDiscount: 0,
    lineItems: [
      {
        planId: 'plan-1',
        name: 'Essentials',
        trackTitle: 'Business IT Management',
        monthlyAmount: 1000,
        periodAmount: 1000,
      },
    ],
    billingCycle: 'monthly',
    selectedPlans: ['plan-1'],
    mode: 'replace',
  };

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('hides removed attempts and excludes checkout snapshots from history', async () => {
    database.user.findUnique.mockResolvedValue({ companyId: 'company-1' });
    database.transaction.findMany.mockResolvedValue([
      {
        id: 'pending-1',
        status: 'Pending',
        amount: 1000,
        checkoutSnapshot: snapshot,
      },
    ]);
    database.transaction.count.mockResolvedValue(1);

    const history = await service.getTransactions('user-1');

    expect(history.transactions[0].status).toBe('Pending');
    expect(history.total).toBe(1);
    expect(history.transactions[0].canResume).toBe(true);
    expect(history.transactions[0]).not.toHaveProperty('checkoutSnapshot');
    expect(history.transactions[0]).not.toHaveProperty('authorizationUrl');
    const firstCall = database.transaction.findMany.mock.calls[0] as unknown[];
    const query = firstCall[0] as {
      where: Record<string, unknown>;
      select: Record<string, boolean>;
    };
    expect(query.where).toEqual({
      companyId: 'company-1',
      status: { not: 'Hidden' },
    });
    expect(query.select.checkoutSnapshot).toBe(true);
    expect(query.select.paystackRef).toBe(true);
    expect(database.transaction.count).toHaveBeenCalledWith({
      where: query.where,
    });
  });

  it('does not give a coworker a resume action or internal administrator notes', async () => {
    database.user.findUnique.mockResolvedValue({ companyId: 'company-1' });
    database.transaction.findMany.mockResolvedValue([
      {
        id: 'pending-1',
        status: 'Pending',
        amount: 1000,
        checkoutSnapshot: snapshot,
      },
      {
        id: 'resolved-1',
        status: 'Resolved',
        amount: 1000,
        checkoutSnapshot: {
          ...snapshot,
          resolution: {
            reason: 'FAILED',
            note: 'Internal investigation details',
            at: '2026-10-11T12:00:00.000Z',
            actor: { id: 'admin-1', firstName: 'Ada', lastName: 'Admin' },
          },
        },
      },
    ]);
    database.transaction.count.mockResolvedValue(2);
    const history = await service.getTransactions('coworker');
    expect(history.transactions[0].canResume).toBe(false);
    expect(history.transactions[1]).toMatchObject({
      resolutionReason: 'FAILED',
    });
    expect(history.transactions[1]).not.toHaveProperty('resolutionNote');
    expect(history.transactions[1]).not.toHaveProperty('resolvedBy');
    expect(history.transactions[1]).not.toHaveProperty('resolvedAt');
  });

  it('counts only settled payments in dashboard spending', async () => {
    database.user.findUnique.mockResolvedValue({
      company: {
        id: 'company-1',
        selectedPlans: [],
        transactions: [{ id: 'pending-1', status: 'Pending', amount: 1000 }],
        tickets: [],
        managers: [],
      },
    });
    database.transaction.aggregate.mockResolvedValue({ _sum: { amount: 500 } });
    database.ticket.count.mockResolvedValue(0);

    const dashboard = await service.getDashboardData('user-1');

    expect(dashboard.totalSpent).toBe(500);
    expect(dashboard.transactions[0].status).toBe('Pending');
    expect(database.transaction.aggregate).toHaveBeenCalledWith({
      where: { companyId: 'company-1', status: 'Paid' },
      _sum: { amount: true },
    });
  });
});
