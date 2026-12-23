import { BadRequestException } from '@nestjs/common';
import { HolidayService } from './holiday.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));
jest.mock('src/reengagement/reengagement.service', () => ({
  ReengagementService: class {},
}));

type Occ = {
  id: string;
  campaignId: string;
  year: number;
  date: Date;
  status: string;
  claimedAt?: Date | null;
  error?: string | null;
  recipientCount?: number;
  failedCount?: number;
  broadcastId?: string | null;
  approvedById?: string | null;
  approvedAt?: Date | null;
  sentAt?: Date | null;
};

const campaign = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  key: 'independence-day',
  name: 'Independence Day',
  rule: 'FIXED',
  month: 10,
  day: 1,
  easterOffset: null,
  subject: 'Happy {{holiday}} from Staxis',
  content: '<p>Hello {{firstName}}, happy {{holiday}} {{year}}</p>',
  inAppMessage: 'Happy {{holiday}}',
  daysBefore: 0,
  enabled: true,
  ...over,
});

const NOW = new Date('2026-10-01T07:30:00Z'); // 08:30 in Lagos on 1 October 2026
const OCT1 = new Date('2026-10-01T00:00:00Z');

function build(
  occs: Occ[],
  opts: {
    camp?: ReturnType<typeof campaign>;
    users?: unknown[];
    mailResult?: { sent: number; failed: number };
  } = {},
) {
  const camp = opts.camp ?? campaign();
  const rows = occs;
  const withCampaign = (o: Occ) => ({ ...o, campaign: camp });
  const matches = (o: Occ, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'claimedAt')
        return o.claimedAt != null && o.claimedAt < (v as { lt: Date }).lt;
      return (o as Record<string, unknown>)[k] === v;
    });
  const prisma = {
    holidayCampaign: {
      findMany: jest.fn().mockResolvedValue([camp]),
      findUnique: jest.fn().mockResolvedValue(camp),
      create: jest.fn(),
    },
    holidayOccurrence: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn((args: { where: { status: string } }) =>
        Promise.resolve(
          rows.filter((o) => o.status === args.where.status).map(withCampaign),
        ),
      ),
      findUnique: jest.fn(
        (args: {
          where: {
            id?: string;
            campaignId_year?: { campaignId: string; year: number };
          };
        }) => {
          const w = args.where;
          const o = w.id
            ? rows.find((r) => r.id === w.id)
            : rows.find(
                (r) =>
                  r.campaignId === w.campaignId_year!.campaignId &&
                  r.year === w.campaignId_year!.year,
              );
          return Promise.resolve(o ? withCampaign(o) : null);
        },
      ),
      updateMany: jest.fn(
        (args: { where: Record<string, unknown>; data: Partial<Occ> }) => {
          let count = 0;
          for (const o of rows) {
            if (matches(o, args.where)) {
              Object.assign(o, args.data);
              count += 1;
            }
          }
          return Promise.resolve({ count });
        },
      ),
      update: jest.fn((args: { where: { id: string }; data: Partial<Occ> }) => {
        const o = rows.find((r) => r.id === args.where.id)!;
        Object.assign(o, args.data);
        return Promise.resolve(o);
      }),
      create: jest.fn((args: { data: Omit<Occ, 'id'> }) => {
        const o = { id: `o${rows.length + 1}`, ...args.data };
        rows.push(o);
        return Promise.resolve(o);
      }),
    },
    user: {
      findMany: jest.fn().mockResolvedValue(
        opts.users ?? [
          { id: 'u1', firstName: 'Ada', lastName: 'Obi', email: 'ada@acme.ng' },
          {
            id: 'u2',
            firstName: '<i>Tunde</i>',
            lastName: 'B',
            email: 'tunde@acme.ng',
          },
        ],
      ),
    },
    notification: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
    broadcast: { create: jest.fn().mockResolvedValue({ id: 'b1' }) },
  };
  const mail = {
    sendPersonalizedBulk: jest
      .fn()
      .mockResolvedValue(opts.mailResult ?? { sent: 2, failed: 0 }),
    sendMail: jest.fn().mockResolvedValue(true),
  };
  const reengagement = {
    unsubscribeUrl: (id: string) => `https://api.test/unsub?u=${id}`,
  };
  const service = new HolidayService(
    prisma as never,
    mail as never,
    reengagement as never,
  );
  return { service, prisma, mail, rows };
}

const due = (over: Partial<Occ> = {}): Occ => ({
  id: 'o1',
  campaignId: 'c1',
  year: 2026,
  date: OCT1,
  status: 'SCHEDULED',
  ...over,
});

describe('HolidayService.processDue', () => {
  it('sends a due greeting by email and in the app, and records it', async () => {
    const { service, mail, prisma, rows } = build([due()]);
    const r = await service.processDue(NOW);
    expect(r).toEqual({ sent: 1, skipped: 0 });
    expect(rows[0].status).toBe('SENT');
    expect(rows[0].recipientCount).toBe(2);
    const calls = mail.sendPersonalizedBulk.mock.calls as unknown[][];
    const messages = calls[0][0] as {
      email: string;
      subject: string;
      html: string;
    }[];
    expect(messages).toHaveLength(2);
    expect(messages[0].subject).toBe('Happy Independence Day from Staxis');
    expect(messages[0].html).toContain(
      'Hello Ada, happy Independence Day 2026',
    );
    expect(messages[0].html).toContain('https://api.test/unsub?u=u1');
    expect(messages[1].html).toContain('Hello &lt;i&gt;Tunde&lt;/i&gt;');
    const noticeCalls = prisma.notification.createMany.mock
      .calls as unknown[][];
    const notices = (
      noticeCalls[0][0] as { data: { type: string; userId: string }[] }
    ).data;
    expect(notices.map((n) => n.type)).toEqual([
      'HOLIDAY_GREETING',
      'HOLIDAY_GREETING',
    ]);
    expect(prisma.broadcast.create).toHaveBeenCalledTimes(1);
  });

  it('only mails clients who have not opted out', async () => {
    const { service, prisma } = build([due()]);
    await service.processDue(NOW);
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { role: 'CLIENT', isDeleted: false, marketingOptOut: false },
      }),
    );
  });

  it('sends only once when two runs overlap', async () => {
    const { service, mail } = build([due()]);
    await Promise.all([service.processDue(NOW), service.processDue(NOW)]);
    expect(mail.sendPersonalizedBulk).toHaveBeenCalledTimes(1);
  });

  it('does not send a greeting again on a later run', async () => {
    const { service, mail } = build([due()]);
    await service.processDue(NOW);
    await service.processDue(new Date('2026-10-01T10:30:00Z'));
    expect(mail.sendPersonalizedBulk).toHaveBeenCalledTimes(1);
  });

  it('waits for the lead day', async () => {
    const { service, mail, rows } = build(
      [due({ date: new Date('2026-10-02T00:00:00Z') })],
      {
        camp: campaign({ daysBefore: 1 }),
      },
    );
    expect((await service.processDue(NOW)).sent).toBe(1);
    expect(rows[0].status).toBe('SENT');
    expect(mail.sendPersonalizedBulk).toHaveBeenCalledTimes(1);

    const later = build([due({ date: new Date('2026-10-05T00:00:00Z') })]);
    expect((await later.service.processDue(NOW)).sent).toBe(0);
    expect(later.mail.sendPersonalizedBulk).not.toHaveBeenCalled();
  });

  it('skips one whose send day has passed', async () => {
    const { service, mail, rows } = build([
      due({ date: new Date('2026-09-28T00:00:00Z') }),
    ]);
    const r = await service.processDue(NOW);
    expect(r).toEqual({ sent: 0, skipped: 1 });
    expect(rows[0].status).toBe('SKIPPED');
    expect(mail.sendPersonalizedBulk).not.toHaveBeenCalled();
  });

  it('does not send a date that is waiting for approval', async () => {
    const { service, mail } = build([due({ status: 'PENDING_APPROVAL' })]);
    expect((await service.processDue(NOW)).sent).toBe(0);
    expect(mail.sendPersonalizedBulk).not.toHaveBeenCalled();
  });

  it('does not send a disabled holiday', async () => {
    const { service, mail } = build([due()], {
      camp: campaign({ enabled: false }),
    });
    expect((await service.processDue(NOW)).sent).toBe(0);
    expect(mail.sendPersonalizedBulk).not.toHaveBeenCalled();
  });

  it('marks it failed when no email could be sent', async () => {
    const { service, rows } = build([due()], {
      mailResult: { sent: 0, failed: 2 },
    });
    expect((await service.processDue(NOW)).sent).toBe(0);
    expect(rows[0].status).toBe('FAILED');
    expect(rows[0].error).toContain('No email could be sent');
  });

  it('marks a send that died partway as failed instead of sending again', async () => {
    const { service, mail, rows } = build([
      due({ status: 'SENDING', claimedAt: new Date('2026-10-01T03:00:00Z') }),
    ]);
    await service.processDue(NOW);
    expect(rows[0].status).toBe('FAILED');
    expect(mail.sendPersonalizedBulk).not.toHaveBeenCalled();
  });
});

describe('HolidayService approvals', () => {
  const eid = () =>
    campaign({
      id: 'c2',
      key: 'eid-al-fitr',
      name: 'Eid-el-Fitr',
      rule: 'MOVABLE',
      month: null,
      day: null,
    });

  it('holds a movable date until it is approved', async () => {
    jest.useFakeTimers().setSystemTime(NOW);
    try {
      const { service, rows } = build([], { camp: eid() });
      await service.setDate({ campaignId: 'c2', date: '2026-12-01' }, 'admin1');
      expect(rows[0].status).toBe('PENDING_APPROVAL');
      await service.approve(rows[0].id, 'admin1');
      expect(rows[0].status).toBe('SCHEDULED');
      expect(rows[0].approvedById).toBe('admin1');
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a moved fixed date scheduled, since staff chose it', async () => {
    jest.useFakeTimers().setSystemTime(NOW);
    try {
      const { service, rows } = build([
        due({ date: new Date('2026-12-25T00:00:00Z'), year: 2026 }),
      ]);
      await service.setDate({ campaignId: 'c1', date: '2026-12-28' }, 'admin1');
      expect(rows[0].status).toBe('SCHEDULED');
      expect(rows[0].date.toISOString().slice(0, 10)).toBe('2026-12-28');
    } finally {
      jest.useRealTimers();
    }
  });

  it('refuses a date that is already past', async () => {
    jest.useFakeTimers().setSystemTime(NOW);
    try {
      const { service } = build([], { camp: eid() });
      await expect(
        service.setDate({ campaignId: 'c2', date: '2026-09-01' }, 'a'),
      ).rejects.toBeInstanceOf(BadRequestException);
    } finally {
      jest.useRealTimers();
    }
  });

  it('refuses to approve something that is not waiting', async () => {
    const { service } = build([due()]);
    await expect(service.approve('o1', 'admin1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('refuses to move a holiday that was already sent', async () => {
    const { service } = build([due({ status: 'SENT' })]);
    await expect(
      service.setDate({ campaignId: 'c1', date: '2026-10-01' }, 'a'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
