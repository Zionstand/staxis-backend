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
        plans: [
          {
            id: 'p1',
            name: 'ELITE',
            price: 175000,
            responseTime: 'Critical issue response: < 2 hours',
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

  it('returns one company, or 404', async () => {
    const { service, findUnique } = build();
    expect((await service.one('c1')).company.name).toBe('FreshYouth MK');
    findUnique.mockResolvedValueOnce(null);
    await expect(service.one('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('exposes no credentials or payment references', async () => {
    const { service } = build();
    const out = JSON.stringify(await service.search('x'));
    for (const word of ['password', 'paystack', 'refreshToken', 'Token']) {
      expect(out).not.toContain(word);
    }
  });
});
