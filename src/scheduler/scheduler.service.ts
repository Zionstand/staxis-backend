import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { RenewalReminderEmail } from 'emails/renewal-reminder-email';
import { NotificationService } from 'src/notification/notification.service';

@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private notification: NotificationService
  ) { }

  /**
   * Runs every day at 8:00 AM server time.
   * Expires trials that have ended and sends 7-day / 3-day warnings.
   */
  @Cron(CronExpression.EVERY_DAY_AT_8AM)
  async handleTrialExpiry() {
    const now = new Date();

    // Mark expired trials as PAST_DUE
    const expired = await this.prisma.company.updateMany({
      where: { status: 'TRIAL', trialEndsAt: { lte: now } },
      data: { status: 'PAST_DUE' },
    });
    if (expired.count > 0) {
      this.logger.log(`Trial expired: ${expired.count} company(s) moved to PAST_DUE`);
    }

    // Send warning emails at 7 and 3 days before expiry
    for (const daysLeft of [7, 3]) {
      const dayStart = new Date(now);
      dayStart.setDate(dayStart.getDate() + daysLeft);
      dayStart.setHours(0, 0, 0, 0);
      const dayEnd = new Date(dayStart);
      dayEnd.setHours(23, 59, 59, 999);

      const companies = await this.prisma.company.findMany({
        where: { status: 'TRIAL', trialEndsAt: { gte: dayStart, lte: dayEnd } },
        include: {
          users: {
            where: { isDeleted: false },
            orderBy: { createdAt: 'asc' },
            take: 1,
            select: { firstName: true, email: true },
          },
        },
      });

      for (const company of companies) {
        const primaryUser = company.users[0];
        if (!primaryUser) continue;

        const upgradeUrl = `${process.env.FRONTEND_URL}/billing`;

        try {
          await this.mail.sendMail({
            toEmail: primaryUser.email,
            toName: primaryUser.firstName,
            subject: `Your Staxis free trial ends in ${daysLeft} days`,
            html: `<p>Hi ${primaryUser.firstName},</p><p>Your 30-day free trial for <strong>${company.name}</strong> expires in <strong>${daysLeft} days</strong>. <a href="${upgradeUrl}">Upgrade to a paid plan</a> to keep uninterrupted access.</p>`,
          });
          this.logger.log(`Trial warning (${daysLeft}d) sent to ${primaryUser.email}`);
        } catch (err) {
          this.logger.error(`Failed to send trial warning to ${primaryUser.email}: ${err}`);
        }
      }
    }
  }

  /**
   * Runs every day at 8:00 AM server time.
   * Sends renewal reminders at 10 days, 5 days, and 0 days (expiry day)
   * before nextBilling for all companies with paymentVerified = true.
   */
  @Cron(CronExpression.EVERY_DAY_AT_8AM)
  async sendRenewalReminders() {
    this.logger.log('Running renewal reminder cron...');

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const targetDays = [10, 5, 0];

    for (const daysLeft of targetDays) {
      const targetDate = new Date(today);
      targetDate.setDate(targetDate.getDate() + daysLeft);
      const targetDateEnd = new Date(targetDate);
      targetDateEnd.setHours(23, 59, 59, 999);

      const companies = await this.prisma.company.findMany({
        where: {
          paymentVerified: true,
          nextBilling: {
            gte: targetDate,
            lte: targetDateEnd,
          },
        },
        include: {
          users: {
            where: { isDeleted: false },
            orderBy: { createdAt: 'asc' },
            take: 1,
            select: {
              firstName: true,
              lastName: true,
              email: true,
            },
          },
          invoices: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: {
              planNames: true,
              total: true,
              billingCycle: true,
            },
          },
        },
      });

      this.logger.log(
        `[${daysLeft}d] Found ${companies.length} companies for renewal reminder`,
      );

      for (const company of companies) {
        const primaryUser = company.users[0];
        const lastInvoice = company.invoices[0];

        if (!primaryUser || !lastInvoice) continue;

        const planIds = company.selectedPlans;
        let planNames = lastInvoice.planNames;

        // If no invoice history, fall back to resolving current plan IDs
        if (!planNames?.length && planIds.length) {
          const plans = await this.prisma.plan.findMany({
            where: { id: { in: planIds } },
            select: { name: true },
          });
          planNames = plans.map((p) => p.name);
        }

        const renewUrl = `${process.env.FRONTEND_URL}/billing`;

        try {
          await this.mail.sendMail({
            toEmail: primaryUser.email,
            toName: primaryUser.firstName,
            subject:
              daysLeft === 0
                ? `Your Staxis subscription expires today — Renew now`
                : `Action Required: Your Staxis subscription expires in ${daysLeft} days`,
            html: RenewalReminderEmail({
              firstName: primaryUser.firstName,
              companyName: company.name,
              planNames,
              amount: lastInvoice.total,
              billingCycle: lastInvoice.billingCycle,
              nextBilling: company.nextBilling!,
              daysLeft,
              renewUrl,
            }),
          });

          this.logger.log(
            `Renewal reminder (${daysLeft}d) sent to ${primaryUser.email} [${company.name}]`,
          );
        } catch (err) {
          this.logger.error(
            `Failed to send renewal reminder to ${primaryUser.email}: ${err}`,
          );
        }
      }
    }
  }

  /**
  * Runs every day at midnight.
  * Deletes notifications older than 90 days.
  */
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
async purgeOldNotifications() {
  try {
    const result = await this.notification.deleteOlderThan90Days(); // ← was this.notificationService
    if (result.count > 0) {
      this.logger.log(`Purged ${result.count} notification(s) older than 90 days`);
    }
  } catch (err) {
    this.logger.error(`Failed to purge old notifications: ${err}`);
  }
}
}
