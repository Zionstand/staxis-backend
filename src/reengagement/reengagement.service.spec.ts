/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment --
 * The Prisma and Mailjet clients are hand-stubbed here rather than typed against
 * the generated client: these tests exist to pin the dispatch behaviour (what is
 * sent, claimed and released), and mirroring Prisma's full delegate types would
 * be far more machinery than the assertions justify.
 */
import { ReengagementService } from './reengagement.service';
import { CAMPAIGN } from './reengagement.constants';

const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

/**
 * Stalled-onboarding is the cheapest campaign to drive end to end — one user
 * query, no plan-name resolution — so it stands in for the shared dispatch
 * path that all three campaigns funnel through.
 */
function buildService(users: any[], logRows: any[] = []) {
  const created: any[] = [];
  const deleted: any[] = [];

  const prisma = {
    user: { findMany: jest.fn().mockResolvedValue(users) },
    dripEmailLog: {
      findMany: jest.fn().mockResolvedValue(logRows),
      findFirst: jest.fn(({ where }: any) =>
        Promise.resolve(
          [...logRows, ...created].find(
            (row) =>
              row.campaign === where.campaign &&
              row.userId === where.userId &&
              row.step === where.step,
          ) ?? null,
        ),
      ),
      create: jest.fn(({ data }: any) => {
        const clash = created.some(
          (r) =>
            r.campaign === data.campaign &&
            r.userId === data.userId &&
            r.step === data.step,
        );
        if (clash) return Promise.reject(new Error('unique constraint'));
        created.push(data);
        return Promise.resolve(data);
      }),
      deleteMany: jest.fn((args: any) => {
        deleted.push(args.where);
        const index = created.findIndex(
          (row) =>
            row.campaign === args.where.campaign &&
            row.userId === args.where.userId &&
            row.step === args.where.step,
        );
        if (index >= 0) created.splice(index, 1);
        return Promise.resolve({ count: 1 });
      }),
    },
  };

  const mail = { sendMail: jest.fn().mockResolvedValue(true) };

  const service = new ReengagementService(prisma as any, mail as any);
  return { service, prisma, mail, created, deleted };
}

const userDueForStep3 = {
  id: 'user-1',
  firstName: 'Ada',
  email: 'ada@example.com',
  createdAt: daysAgo(4), // day 4 → step 3
  companyId: 'co-1',
  company: { name: 'Ada Logistics', industry: 'Logistics', selectedPlans: [] },
};

describe('dry run', () => {
  it('sends nothing and writes nothing', async () => {
    const { service, mail, created } = buildService([userDueForStep3]);

    const result = await service.runStalledOnboarding({ dryRun: true });

    expect(mail.sendMail).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
    expect(result.dryRun).toBe(true);
  });

  it('reports exactly who would receive what', async () => {
    const { service } = buildService([userDueForStep3]);

    const result = await service.runStalledOnboarding({ dryRun: true });

    expect(result.sent).toBe(1);
    expect(result.preview).toHaveLength(1);
    expect(result.preview[0]).toMatchObject({
      campaign: CAMPAIGN.STALLED_ONBOARDING,
      step: 3,
      userId: 'user-1',
      email: 'ada@example.com',
      companyName: 'Ada Logistics',
    });
    expect(result.preview[0].subject).toBeTruthy();
  });

  it('renders the email so a broken template surfaces before the live run', async () => {
    const { service } = buildService([userDueForStep3]);

    const result = await service.runStalledOnboarding({ dryRun: true });

    expect(result.preview[0].htmlBytes).toBeGreaterThan(0);
    // Gmail clips over ~102KB; these templates should be nowhere near it.
    expect(result.preview[0].htmlBytes).toBeLessThan(102_000);
  });

  it('is repeatable — a second dry run returns the same answer', async () => {
    const { service } = buildService([userDueForStep3]);

    const first = await service.runStalledOnboarding({ dryRun: true });
    const second = await service.runStalledOnboarding({ dryRun: true });

    expect(second.sent).toBe(first.sent);
    expect(second.preview).toEqual(first.preview);
  });

  it('excludes recipients already sent that step', async () => {
    const { service, mail } = buildService(
      [userDueForStep3],
      [{ userId: 'user-1', step: 3 }],
    );

    const result = await service.runStalledOnboarding({ dryRun: true });

    expect(result.sent).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.preview).toHaveLength(0);
    expect(mail.sendMail).not.toHaveBeenCalled();
  });

  it('omits users who are not yet due for any step', async () => {
    const tooNew = { ...userDueForStep3, createdAt: daysAgo(0) };
    const { service } = buildService([tooNew]);

    const result = await service.runStalledOnboarding({ dryRun: true });

    expect(result.candidates).toBe(1);
    expect(result.sent).toBe(0);
    expect(result.preview).toHaveLength(0);
  });
});

describe('onboarding stage detection', () => {
  const stageOf = async (company: any) => {
    const { service, mail } = buildService([
      { ...userDueForStep3, company, companyId: company ? 'co-1' : null },
    ]);
    await service.runStalledOnboarding();
    return mail.sendMail.mock.calls[0][0] as { subject: string; html: string };
  };

  it('treats a fully onboarded company as the plan stage', async () => {
    const mailed = await stageOf({
      name: 'Ada Logistics',
      industry: 'Logistics',
      selectedPlans: [],
    });

    expect(mailed.html).toContain('Ada Logistics');
    expect(mailed.html).toContain('choosing which services');
  });

  it('treats no company at all as the company stage', async () => {
    const mailed = await stageOf(null);

    expect(mailed.html).toContain('have not told us about your business');
  });

  it('treats a payment-created placeholder as the company stage', async () => {
    // payment.service builds these when someone pays before onboarding: name
    // is the user's own full name, every other field null.
    const mailed = await stageOf({
      name: 'Ada Okoye',
      industry: null,
      selectedPlans: [],
    });

    expect(mailed.html).toContain('have not told us about your business');
    // Must not address the person's own name as though it were their business.
    expect(mailed.html).not.toContain('Ada Okoye');
    expect(mailed.html).not.toContain('choosing which services');
  });
});

describe('live run', () => {
  it('claims the slot before sending, then sends', async () => {
    const { service, mail, created } = buildService([userDueForStep3]);

    const result = await service.runStalledOnboarding();

    expect(mail.sendMail).toHaveBeenCalledTimes(1);
    expect(mail.sendMail.mock.calls[0][0].toEmail).toBe('ada@example.com');
    expect(created).toEqual([
      expect.objectContaining({
        campaign: CAMPAIGN.STALLED_ONBOARDING,
        userId: 'user-1',
        step: 3,
      }),
    ]);
    expect(result.sent).toBe(1);
    expect(result.dryRun).toBe(false);
  });

  it('releases the claim when the send fails, so it retries tomorrow', async () => {
    const { service, mail, deleted } = buildService([userDueForStep3]);
    mail.sendMail.mockResolvedValue(false);

    const result = await service.runStalledOnboarding();

    expect(result.failed).toBe(1);
    expect(result.sent).toBe(0);
    expect(deleted).toEqual([
      { campaign: CAMPAIGN.STALLED_ONBOARDING, userId: 'user-1', step: 3 },
    ]);
  });

  it('sends nothing on a repeat run — the unique constraint holds', async () => {
    const { service, mail } = buildService([userDueForStep3]);

    await service.runStalledOnboarding();
    const second = await service.runStalledOnboarding();

    expect(mail.sendMail).toHaveBeenCalledTimes(1);
    expect(second.sent).toBe(0);
    expect(second.skipped).toBe(1);
  });

  it('does not preload the sent-steps snapshot on a live run', async () => {
    const { service, prisma } = buildService([userDueForStep3]);

    await service.runStalledOnboarding();

    // Live path relies on the atomic claim; a snapshot would go stale against
    // a concurrent replica mid-run.
    expect(prisma.dripEmailLog.findMany).not.toHaveBeenCalled();
  });
});

describe('abandoned checkout', () => {
  const company = {
    id: 'co-1',
    name: 'Ada Logistics',
    selectedPlans: ['p1'],
    amount: 90000,
    subscriptionType: 'monthly',
    planSelectedAt: daysAgo(14),
    createdAt: daysAgo(20),
    users: [userDueForStep3],
  };

  const build = () => {
    const built = buildService([]);
    const findMany = jest.fn().mockResolvedValue([company]);
    Object.assign(built.prisma, {
      company: { findMany },
      plan: { findMany: jest.fn().mockResolvedValue([]) },
    });
    return { ...built, findMany };
  };

  it('leaves out companies with a recent invoice awaiting transfer', async () => {
    const { service, findMany } = build();
    await service.runAbandonedCheckout();
    const { none } = findMany.mock.calls[0][0].where.transactions;
    expect(none.status).toBe('AwaitingTransfer');
    // Past the 7-day due date plus 3 days to confirm, reminders resume.
    const pausedDays = (Date.now() - Number(none.date.gte)) / 86_400_000;
    expect(pausedDays).toBeCloseTo(10, 2);
  });

  it('asks for payment on day 14 and offers no trial', async () => {
    const { service, mail } = build();
    await service.runAbandonedCheckout();
    const { subject, html } = mail.sendMail.mock.calls[0][0];
    expect(`${subject} ${html}`).not.toMatch(/trial|free for 30/i);
    expect(html).toContain('/billing');
  });
});
