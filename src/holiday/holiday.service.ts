import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type {
  HolidayCampaign,
  HolidayOccurrence,
} from 'generated/prisma/client';
import { MailService } from 'src/mail/mail.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { ReengagementService } from 'src/reengagement/reengagement.service';
import {
  dateFor,
  fill,
  HOLIDAY_DEFAULTS,
  lagosToday,
  sameDay,
  sendDay,
} from './nigerian-holidays';
import type {
  SetHolidayDateDto,
  UpdateHolidayCampaignDto,
} from './dto/holiday.dto';

const STUCK_AFTER_MS = 2 * 60 * 60 * 1000;

type Occurrence = HolidayOccurrence & { campaign: HolidayCampaign };

@Injectable()
export class HolidayService implements OnModuleInit {
  private readonly log = new Logger(HolidayService.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private reengagement: ReengagementService,
  ) {}

  async onModuleInit() {
    try {
      await this.seed();
      const year = lagosToday().getUTCFullYear();
      await this.ensureOccurrences(year);
      await this.ensureOccurrences(year + 1);
    } catch (err) {
      // Never stop the API from starting because the holiday tables are not there yet.
      this.log.error(`Holiday calendar setup failed: ${err}`);
    }
  }

  // Adds any default holiday that is missing. Never overwrites an edited message.
  async seed() {
    for (const h of HOLIDAY_DEFAULTS) {
      const exists = await this.prisma.holidayCampaign.findUnique({
        where: { key: h.key },
      });
      if (exists) continue;
      await this.prisma.holidayCampaign.create({
        data: {
          key: h.key,
          name: h.name,
          rule: h.rule,
          month: h.month,
          day: h.day,
          easterOffset: h.easterOffset,
          subject: h.subject,
          content: h.content,
          inAppMessage: h.inAppMessage,
        },
      });
    }
  }

  // Fixed and Easter-based holidays get their date for the year on their own. Movable ones wait
  // for staff.
  async ensureOccurrences(year: number) {
    const campaigns = await this.prisma.holidayCampaign.findMany();
    const data = campaigns.flatMap((c) => {
      const date = dateFor(c, year);
      return date
        ? [{ campaignId: c.id, year, date, status: 'SCHEDULED' as const }]
        : [];
    });
    if (data.length) {
      await this.prisma.holidayOccurrence.createMany({
        data,
        skipDuplicates: true,
      });
    }
  }

  // ── Admin ──────────────────────────────────────────────────────────────────

  async list(year: number) {
    await this.ensureOccurrences(year);
    const campaigns = await this.prisma.holidayCampaign.findMany({
      include: { occurrences: { where: { year } } },
    });
    const rows = campaigns.map(({ occurrences, ...campaign }) => ({
      ...campaign,
      occurrence: occurrences[0] ?? null,
    }));
    rows.sort((a, b) => {
      const da = a.occurrence?.date.getTime() ?? Infinity;
      const db = b.occurrence?.date.getTime() ?? Infinity;
      return da - db || a.name.localeCompare(b.name);
    });
    return { year, holidays: rows };
  }

  async updateCampaign(id: string, dto: UpdateHolidayCampaignDto) {
    const found = await this.prisma.holidayCampaign.findUnique({
      where: { id },
    });
    if (!found) throw new NotFoundException('Holiday not found');
    return this.prisma.holidayCampaign.update({ where: { id }, data: dto });
  }

  // Sets the date for one year. A movable holiday then waits for approval; a fixed one that
  // staff moved (a holiday observed on the Monday) stays scheduled, because staff chose it.
  async setDate(dto: SetHolidayDateDto, adminId: string) {
    const campaign = await this.prisma.holidayCampaign.findUnique({
      where: { id: dto.campaignId },
    });
    if (!campaign) throw new NotFoundException('Holiday not found');
    const date = new Date(`${dto.date}T00:00:00.000Z`);
    const year = date.getUTCFullYear();
    if (sendDay(date, campaign.daysBefore) < lagosToday()) {
      throw new BadRequestException(
        'That date is too soon or already past to send a greeting',
      );
    }
    const existing = await this.prisma.holidayOccurrence.findUnique({
      where: { campaignId_year: { campaignId: campaign.id, year } },
    });
    if (
      existing &&
      (existing.status === 'SENDING' || existing.status === 'SENT')
    ) {
      throw new BadRequestException(
        'This holiday has already been sent for that year',
      );
    }
    const movable = campaign.rule === 'MOVABLE';
    const data = {
      date,
      status: movable ? ('PENDING_APPROVAL' as const) : ('SCHEDULED' as const),
      approvedById: movable ? null : adminId,
      approvedAt: movable ? null : new Date(),
      error: null,
    };
    return existing
      ? this.prisma.holidayOccurrence.update({
          where: { id: existing.id },
          data,
        })
      : this.prisma.holidayOccurrence.create({
          data: { campaignId: campaign.id, year, ...data },
        });
  }

  private async load(id: string): Promise<Occurrence> {
    const occ = await this.prisma.holidayOccurrence.findUnique({
      where: { id },
      include: { campaign: true },
    });
    if (!occ) throw new NotFoundException('Holiday date not found');
    return occ;
  }

  async approve(id: string, adminId: string) {
    const occ = await this.load(id);
    if (occ.status !== 'PENDING_APPROVAL') {
      throw new BadRequestException(
        'Only a date waiting for approval can be approved',
      );
    }
    if (sendDay(occ.date, occ.campaign.daysBefore) < lagosToday()) {
      throw new BadRequestException(
        'The send day has already passed. Set a new date.',
      );
    }
    const done = await this.prisma.holidayOccurrence.updateMany({
      where: { id, status: 'PENDING_APPROVAL' },
      data: {
        status: 'SCHEDULED',
        approvedById: adminId,
        approvedAt: new Date(),
      },
    });
    if (done.count !== 1)
      throw new BadRequestException('This date was already handled');
    return this.load(id);
  }

  async skip(id: string) {
    const occ = await this.load(id);
    if (!['PENDING_APPROVAL', 'SCHEDULED', 'FAILED'].includes(occ.status)) {
      throw new BadRequestException('This greeting can no longer be skipped');
    }
    await this.prisma.holidayOccurrence.updateMany({
      where: { id, status: occ.status },
      data: { status: 'SKIPPED', error: null },
    });
    return this.load(id);
  }

  // Sends a failed greeting again now. Claimed first, so two clicks cannot send it twice.
  async retry(id: string) {
    const occ = await this.load(id);
    if (occ.status !== 'FAILED')
      throw new BadRequestException('Only a failed greeting can be retried');
    const claimed = await this.prisma.holidayOccurrence.updateMany({
      where: { id, status: 'FAILED' },
      data: { status: 'SENDING', claimedAt: new Date(), error: null },
    });
    if (claimed.count !== 1)
      throw new BadRequestException('This greeting is already being sent');
    await this.deliver(occ);
    return this.load(id);
  }

  // One email to the admin who asked, to see the greeting before it goes to everyone.
  async sendTest(campaignId: string, adminId: string) {
    const [campaign, admin] = await Promise.all([
      this.prisma.holidayCampaign.findUnique({ where: { id: campaignId } }),
      this.prisma.user.findUnique({
        where: { id: adminId },
        select: { email: true, firstName: true },
      }),
    ]);
    if (!campaign) throw new NotFoundException('Holiday not found');
    if (!admin) throw new NotFoundException('Admin not found');
    const year = lagosToday().getUTCFullYear();
    const vars = { firstName: admin.firstName, holiday: campaign.name, year };
    const ok = await this.mail.sendMail({
      toEmail: admin.email,
      toName: admin.firstName,
      subject: `[Test] ${fill(campaign.subject, vars)}`,
      html: fill(campaign.content, vars) + this.footer('#'),
    });
    return { sent: ok };
  }

  // ── Sending ────────────────────────────────────────────────────────────────

  // Every hour from 8:00 to 17:00 Nigerian time. A greeting goes out in the first run on its
  // day; one claimed by a run cannot be claimed by another.
  @Cron('0 8-17 * * *', { timeZone: 'Africa/Lagos' })
  async runDue() {
    try {
      await this.processDue(new Date());
    } catch (err) {
      this.log.error(`Holiday run failed: ${err}`);
    }
  }

  async processDue(now: Date): Promise<{ sent: number; skipped: number }> {
    const today = lagosToday(now);
    await this.ensureOccurrences(today.getUTCFullYear());
    if (today.getUTCMonth() >= 10)
      await this.ensureOccurrences(today.getUTCFullYear() + 1);

    // A send that died partway is not retried on its own, because some people may already have
    // the email. It is marked failed for staff to look at.
    await this.prisma.holidayOccurrence.updateMany({
      where: {
        status: 'SENDING',
        claimedAt: { lt: new Date(now.getTime() - STUCK_AFTER_MS) },
      },
      data: {
        status: 'FAILED',
        error: 'The send was interrupted. Check recipients before retrying.',
      },
    });

    const open = (await this.prisma.holidayOccurrence.findMany({
      where: { status: 'SCHEDULED' },
      include: { campaign: true },
    })) as Occurrence[];

    let skipped = 0;
    const due: Occurrence[] = [];
    for (const occ of open) {
      const sendOn = sendDay(occ.date, occ.campaign.daysBefore);
      if (sendOn < today) {
        const r = await this.prisma.holidayOccurrence.updateMany({
          where: { id: occ.id, status: 'SCHEDULED' },
          data: {
            status: 'SKIPPED',
            error: 'The send day passed before this was sent.',
          },
        });
        skipped += r.count;
      } else if (sameDay(sendOn, today) && occ.campaign.enabled) {
        due.push(occ);
      }
    }

    let sent = 0;
    for (const occ of due) {
      const claimed = await this.prisma.holidayOccurrence.updateMany({
        where: { id: occ.id, status: 'SCHEDULED' },
        data: { status: 'SENDING', claimedAt: now },
      });
      if (claimed.count !== 1) continue;
      if (await this.deliver(occ)) sent += 1;
    }
    return { sent, skipped };
  }

  private async deliver(occ: Occurrence): Promise<boolean> {
    try {
      const r = await this.sendCampaign(occ.campaign, occ.date);
      if (r.recipients > 0 && r.sent === 0) {
        throw new Error(`No email could be sent to ${r.recipients} people`);
      }
      await this.prisma.holidayOccurrence.update({
        where: { id: occ.id },
        data: {
          status: 'SENT',
          sentAt: new Date(),
          recipientCount: r.sent,
          failedCount: r.failed,
          broadcastId: r.broadcastId,
          error: r.failed ? `${r.failed} emails failed` : null,
        },
      });
      this.log.log(
        `${occ.campaign.name} ${occ.year}: sent to ${r.sent}, ${r.failed} failed`,
      );
      return true;
    } catch (err) {
      this.log.error(`${occ.campaign.name} ${occ.year} failed: ${err}`);
      await this.prisma.holidayOccurrence.update({
        where: { id: occ.id },
        data: {
          status: 'FAILED',
          error: String(err instanceof Error ? err.message : err).slice(0, 300),
        },
      });
      return false;
    }
  }

  async sendCampaign(campaign: HolidayCampaign, date: Date) {
    const year = date.getUTCFullYear();
    const users = await this.prisma.user.findMany({
      where: { role: 'CLIENT', isDeleted: false, marketingOptOut: false },
      select: { id: true, firstName: true, lastName: true, email: true },
    });
    const people = users.filter((u) => u.email);

    const { sent, failed } = await this.mail.sendPersonalizedBulk(
      people.map((u) => {
        const vars = { firstName: u.firstName, holiday: campaign.name, year };
        return {
          email: u.email,
          name: `${u.firstName} ${u.lastName}`.trim(),
          subject: fill(campaign.subject, vars),
          html:
            fill(campaign.content, vars) +
            this.footer(this.reengagement.unsubscribeUrl(u.id)),
        };
      }),
    );

    // In-app notices are written straight to the table, not through the notification service,
    // so a holiday greeting does not also become a mobile push.
    try {
      const message = fill(campaign.inAppMessage, {
        firstName: '',
        holiday: campaign.name,
        year,
      });
      const title = fill(campaign.subject, {
        firstName: '',
        holiday: campaign.name,
        year,
      });
      for (let i = 0; i < people.length; i += 1000) {
        await this.prisma.notification.createMany({
          data: people.slice(i, i + 1000).map((u) => ({
            type: 'HOLIDAY_GREETING' as const,
            title,
            message,
            userId: u.id,
            recipientType: 'USER' as const,
            metadata: { holiday: campaign.key, year },
          })),
        });
      }
    } catch (err) {
      this.log.error(`In-app holiday notices failed: ${err}`);
    }

    const broadcast = await this.prisma.broadcast.create({
      data: {
        subject: fill(campaign.subject, {
          firstName: '',
          holiday: campaign.name,
          year,
        }),
        content: campaign.content,
        recipientCount: sent,
        targetTrackIds: [],
      },
    });
    return {
      recipients: people.length,
      sent,
      failed,
      broadcastId: broadcast.id,
    };
  }

  // ── Footer ─────────────────────────────────────────────────────────────────

  private footer(link: string): string {
    return `<p style="margin-top:28px;font-size:12px;color:#94a3b8;">You get this because you have a Staxis account. <a href="${link}">Unsubscribe from these emails</a>.</p>`;
  }
}
