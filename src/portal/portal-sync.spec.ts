import {
  ExecutionContext,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PortalSyncGuard } from './portal-sync.guard';
import { PortalSyncService } from './portal-sync.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

const SECRET = 'portal-sync-secret-at-least-32-characters-x';

const ctx = (authorization?: string) =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization } }),
    }),
  }) as unknown as ExecutionContext;

describe('PortalSyncGuard', () => {
  const guard = new PortalSyncGuard();
  afterEach(() => delete process.env.PORTAL_SYNC_SECRET);

  it('does not exist until a long enough secret is set', () => {
    expect(() => guard.canActivate(ctx(`Bearer ${SECRET}`))).toThrow(
      NotFoundException,
    );
    process.env.PORTAL_SYNC_SECRET = 'short';
    expect(() => guard.canActivate(ctx('Bearer short'))).toThrow(
      NotFoundException,
    );
  });

  it('lets the portal in with the secret', () => {
    process.env.PORTAL_SYNC_SECRET = SECRET;
    expect(guard.canActivate(ctx(`Bearer ${SECRET}`))).toBe(true);
  });

  it('refuses a missing, wrong or differently shaped key', () => {
    process.env.PORTAL_SYNC_SECRET = SECRET;
    for (const h of [
      undefined,
      '',
      'Bearer ',
      'Bearer nope',
      SECRET,
      `Basic ${SECRET}`,
      `Bearer ${SECRET}x`,
    ]) {
      expect(() => guard.canActivate(ctx(h))).toThrow(UnauthorizedException);
    }
  });
});

describe('PortalSyncService', () => {
  const company = {
    id: 'c1',
    name: 'FreshYouth MK',
    status: 'ACTIVE',
    paymentVerified: true,
    subscriptionType: 'subscription',
    amount: 175000,
    nextBilling: new Date('2027-01-10'),
    trialEndsAt: null,
    gracePeriodEndsAt: null,
    websiteUrl: 'https://freshyouth.org',
    selectedPlans: ['p1', 'gone'],
    users: [{ email: 'ceo@freshyouth.org', firstName: 'Ada', lastName: 'Obi' }],
  };

  function build() {
    const findMany = jest.fn().mockResolvedValue([company]);
    const findUnique = jest.fn().mockResolvedValue(company);
    const planFindMany = jest.fn().mockResolvedValue([
      {
        id: 'p1',
        name: 'ELITE',
        price: 175000,
        responseTime: 'Critical issue response: < 2 hours',
        setupFee: null,
        forLabel: 'complex infrastructure',
        features: ['Everything in Advanced'],
        isCustom: false,
        order: 3,
        trackId: 't1',
        track: { label: 'TRACK 1', title: 'Website Management & Security' },
      },
    ]);
    const service = new PortalSyncService({
      company: { findMany, findUnique },
      plan: { findMany: planFindMany },
    } as never);
    return { service, findMany, findUnique, planFindMany };
  }

  it('shapes a company with its plans and contacts, leaving out a plan that no longer exists', async () => {
    const { service } = build();
    const { companies } = await service.search('fresh');
    expect(companies).toEqual([
      {
        id: 'c1',
        name: 'FreshYouth MK',
        status: 'ACTIVE',
        paymentVerified: true,
        subscriptionType: 'subscription',
        amount: 175000,
        nextBilling: new Date('2027-01-10'),
        trialEndsAt: null,
        gracePeriodEndsAt: null,
        websiteUrl: 'https://freshyouth.org',
        plans: [
          {
            id: 'p1',
            name: 'ELITE',
            price: 175000,
            responseTime: 'Critical issue response: < 2 hours',
            setupFee: null,
            forLabel: 'complex infrastructure',
            features: ['Everything in Advanced'],
            isCustom: false,
            order: 3,
            trackId: 't1',
            track: 'Website Management & Security',
          },
        ],
        contacts: [{ email: 'ceo@freshyouth.org', name: 'Ada Obi' }],
      },
    ]);
  });

  it('searches the company name and the email of its people, capped at 20', async () => {
    const { service, findMany } = build();
    await service.search('  FRESH ');
    const arg = (findMany.mock.calls as unknown[][])[0][0] as {
      where: { OR: unknown[] };
      take: number;
    };
    expect(arg.take).toBe(20);
    expect(JSON.stringify(arg.where.OR)).toContain('"contains":"FRESH"');
    expect(JSON.stringify(arg.where.OR)).toContain('"insensitive"');
  });

  it('lists verified companies first paid within the window, ids only', async () => {
    const groupBy = jest
      .fn()
      .mockResolvedValue([{ companyId: 'c1', _min: { date: new Date() } }]);
    const service = new PortalSyncService({
      transaction: { groupBy },
    } as never);
    const before = Date.now();
    expect(await service.firstPaid(7)).toEqual({ ids: ['c1'] });
    const arg = (groupBy.mock.calls as unknown[][])[0][0] as {
      where: unknown;
      having: { date: { _min: { gte: Date } } };
    };
    expect(arg.where).toEqual({
      status: 'Paid',
      company: { paymentVerified: true },
    });
    const since = arg.having.date._min.gte.getTime();
    expect(before - since).toBeGreaterThanOrEqual(7 * 86_400_000 - 1000);
    expect(before - since).toBeLessThanOrEqual(7 * 86_400_000 + 1000);
  });

  it('returns one company, or 404', async () => {
    const { service, findUnique } = build();
    expect((await service.one('c1')).company.name).toBe('FreshYouth MK');
    findUnique.mockResolvedValueOnce(null);
    await expect(service.one('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists active plans by track in display order, with their text', async () => {
    const trackFindMany = jest.fn().mockResolvedValue([
      {
        id: 't1',
        title: 'Digital Systems',
        label: 'TRACK 1',
        plans: [
          {
            id: 'p1',
            name: 'Elite',
            price: 185000,
            setupFee: null,
            responseTime: 'Incident response: 2 hours',
            forLabel: 'complex infrastructure',
            features: [
              'Everything in Advanced',
              '2-hour critical incident response SLA',
            ],
            isCustom: false,
            order: 3,
            trackId: 't1',
          },
        ],
      },
    ]);
    const service = new PortalSyncService({
      track: { findMany: trackFindMany },
    } as never);
    const out = await service.plans();
    expect(out.tracks).toHaveLength(1);
    expect(out.tracks[0].plans[0]).toMatchObject({
      name: 'Elite',
      track: 'Digital Systems',
      order: 3,
    });
    const arg = (trackFindMany.mock.calls as unknown[][])[0][0] as {
      orderBy: unknown;
      select: { plans: { where: unknown; orderBy: unknown } };
    };
    expect(arg.orderBy).toEqual({ order: 'asc' });
    expect(arg.select.plans.where).toEqual({ isActive: true });
    expect(arg.select.plans.orderBy).toEqual({ order: 'asc' });
    const text = JSON.stringify(out);
    for (const word of ['paystack', 'Paystack'])
      expect(text).not.toContain(word);
  });

  it('exposes no credentials or payment references', async () => {
    const { service } = build();
    const out = JSON.stringify(await service.search('x'));
    for (const word of ['password', 'paystack', 'refreshToken', 'Token']) {
      expect(out).not.toContain(word);
    }
  });
});

describe('PortalSyncService.staff', () => {
  it('lists admins with a lower-cased email, a name and a position, and skips deleted users', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'a1',
        position: 'SUPER_ADMIN',
        user: {
          email: 'David@Zionstand.com',
          firstName: 'David',
          lastName: 'Z',
        },
      },
    ]);
    const service = new PortalSyncService({ admin: { findMany } } as never);
    const { staff } = await service.staff();
    expect(staff).toEqual([
      {
        id: 'a1',
        email: 'david@zionstand.com',
        name: 'David Z',
        position: 'SUPER_ADMIN',
      },
    ]);
    const arg = (findMany.mock.calls as unknown[][])[0][0] as {
      where: unknown;
      select: unknown;
    };
    expect(JSON.stringify(arg.where)).toContain('"isDeleted":{"not":true}');
    // Nothing that could sign anyone in is ever selected.
    expect(JSON.stringify(arg.select)).not.toMatch(/password|token|secret/i);
  });
});
