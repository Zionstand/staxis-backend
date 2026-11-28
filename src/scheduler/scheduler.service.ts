import { Injectable, Logger } from '@nestjs/common';
import { isWindowTick } from 'src/utils/background-window';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { RenewalReminderEmail } from 'emails/renewal-reminder-email';
import { NotificationService } from 'src/notification/notification.service';
import {
  NotificationType,
  RecipientType,
} from 'src/notification/enums/notification-type.enum';
import { TicketService } from 'src/ticket/ticket.service';
import {
  InvoiceStatus,
  ServiceOrderStatus,
  ServiceRequestStatus,
} from 'generated/prisma/enums';

const GRACE_PERIOD_DAYS = 7;
const TICKET_INACTIVITY_HOURS = 72;
const RECONCILE_STALE_MINUTES = 30;

function gracePeriodDate(from: Date): Date {
  const d = new Date(from);
  d.setDate(d.getDate() + GRACE_PERIOD_DAYS);
  return d;
}

@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private notification: NotificationService,
    private ticket: TicketService,
  ) {}

  /**
   * Runs every day at 2:00 AM server time.
   * Auto-closes support tickets with no activity for 72 hours
   * (last reply or status change). Each closed ticket notifies and emails the subscriber.
   */
  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async handleStaleTicketAutoClose() {
    try {
      const closed = await this.ticket.autoCloseStaleTickets(
        TICKET_INACTIVITY_HOURS,
      );
      if (closed > 0) {
        this.logger.log(
          `Auto-closed ${closed} ticket(s) inactive for ${TICKET_INACTIVITY_HOURS}h`,
        );
      }
    } catch (err) {
      this.logger.error(`Failed to auto-close stale tickets: ${err}`);
    }
  }

  /**
   * Runs every day at 8:00 AM server time.
   * Expires trials that have ended (sets grace period + fires TRIAL_ENDED notification)
   * and sends 7-day / 3-day warning emails before expiry.
   */
  @Cron(CronExpression.EVERY_DAY_AT_8AM)
  async handleTrialExpiry() {
    const now = new Date();
    const graceEnd = gracePeriodDate(now);

    // Find expired trials first so we can notify each company individually
    const expiredTrials = await this.prisma.company.findMany({
      where: { status: 'TRIAL', trialEndsAt: { lte: now } },
      select: { id: true, name: true },
    });

    if (expiredTrials.length > 0) {
      // Bulk status update — also sets the 7-day grace window
      await this.prisma.company.updateMany({
        where: { id: { in: expiredTrials.map((c) => c.id) } },
        data: { status: 'PAST_DUE', gracePeriodEndsAt: graceEnd },
      });

      this.logger.log(
        `Trial expired: ${expiredTrials.length} company(s) moved to PAST_DUE (grace until ${graceEnd.toISOString()})`,
      );

      // In-app notification per company
      for (const company of expiredTrials) {
        try {
          await this.notification.create({
            type: NotificationType.TRIAL_ENDED,
            title: 'Free Trial Ended',
            message: `Your free trial has ended. You have a ${GRACE_PERIOD_DAYS}-day grace period — upgrade to a paid plan to keep uninterrupted access.`,
            companyId: company.id,
            recipientType: RecipientType.USER,
            metadata: { gracePeriodEndsAt: graceEnd.toISOString() },
          });
        } catch (err) {
          this.logger.error(
            `Failed to create TRIAL_ENDED notification for company ${company.id}: ${err}`,
          );
        }
      }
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
          this.logger.log(
            `Trial warning (${daysLeft}d) sent to ${primaryUser.email}`,
          );
        } catch (err) {
          this.logger.error(
            `Failed to send trial warning to ${primaryUser.email}: ${err}`,
          );
        }
      }
    }
  }

  /**
   * Runs every day at 8:00 AM server time.
   * Marks active paid subscriptions as PAST_DUE when their nextBilling date has passed,
   * sets a 7-day grace period, fires SUBSCRIPTION_PAST_DUE notification, and emails the owner.
   */
  @Cron(CronExpression.EVERY_DAY_AT_8AM)
  async handleBillingExpiry() {
    const now = new Date();
    const graceEnd = gracePeriodDate(now);

    const expired = await this.prisma.company.findMany({
      where: {
        status: 'ACTIVE',
        paymentVerified: true,
        nextBilling: { lte: now },
      },
      include: {
        users: {
          where: { isDeleted: false },
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: { firstName: true, email: true },
        },
      },
    });

    if (expired.length === 0) return;

    await this.prisma.company.updateMany({
      where: { id: { in: expired.map((c) => c.id) } },
      data: { status: 'PAST_DUE', gracePeriodEndsAt: graceEnd },
    });

    this.logger.log(
      `Billing expired: ${expired.length} company(s) moved to PAST_DUE (grace until ${graceEnd.toISOString()})`,
    );

    const renewUrl = `${process.env.FRONTEND_URL}/billing`;

    for (const company of expired) {
      // In-app notification
      try {
        await this.notification.create({
          type: NotificationType.SUBSCRIPTION_PAST_DUE,
          title: 'Subscription Payment Overdue',
          message: `Your subscription has expired. Renew within ${GRACE_PERIOD_DAYS} days to avoid service interruption.`,
          companyId: company.id,
          recipientType: RecipientType.USER,
          metadata: { gracePeriodEndsAt: graceEnd.toISOString() },
        });
      } catch (err) {
        this.logger.error(
          `Failed to create SUBSCRIPTION_PAST_DUE notification for company ${company.id}: ${err}`,
        );
      }

      // Email the primary contact
      const primaryUser = company.users[0];
      if (!primaryUser) continue;

      try {
        await this.mail.sendMail({
          toEmail: primaryUser.email,
          toName: primaryUser.firstName,
          subject: 'Action Required: Your Staxis subscription has expired',
          html: `<p>Hi ${primaryUser.firstName},</p>
<p>Your subscription for <strong>${company.name}</strong> has expired.</p>
<p>You have a <strong>${GRACE_PERIOD_DAYS}-day grace period</strong> (until ${graceEnd.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}) during which you can still access your account.</p>
<p><a href="${renewUrl}" style="background:#16a34a;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;">Renew Subscription</a></p>
<p>If you need help, reply to this email or contact our support team.</p>`,
        });
        this.logger.log(
          `Billing expiry email sent to ${primaryUser.email} [${company.name}]`,
        );
      } catch (err) {
        this.logger.error(
          `Failed to send billing expiry email to ${primaryUser.email}: ${err}`,
        );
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
      const result = await this.notification.deleteOlderThan90Days();
      if (result.count > 0) {
        this.logger.log(
          `Purged ${result.count} notification(s) older than 90 days`,
        );
      }
    } catch (err) {
      this.logger.error(`Failed to purge old notifications: ${err}`);
    }
  }

  /**
   * Runs every 30 minutes.
   * Reconciles on-demand payments that Paystack collected but the backend
   * never verified — e.g. the frontend callback failed, the user closed the
   * tab, or SubscriptionGuard blocked the verify endpoint (now fixed).
   *
   * Fetches the last 24 hours of successful Paystack transactions, filters
   * out references already recorded, and matches the remainder against stale
   * PENDING_PAYMENT orders or INVOICED requests by customer email + amount.
   */
  // Fires every minute but works every 30 (or on the window clock, see utils/background-window.ts).
  @Cron(CronExpression.EVERY_MINUTE)
  async reconcileOnDemandPayments() {
    if (!isWindowTick(new Date(), undefined, 30)) return;
    try {
      const reconciled = await this.doReconcile();
      if (reconciled > 0) {
        this.logger.log(`Reconciled ${reconciled} on-demand payment(s)`);
      }
    } catch (err) {
      this.logger.error(`Payment reconciliation failed: ${err}`);
    }
  }

  private async doReconcile(): Promise<number> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const staleThreshold = new Date(
      Date.now() - RECONCILE_STALE_MINUTES * 60 * 1000,
    );

    const paystackTxns = await this.fetchRecentPaystackTransactions(since);
    if (!paystackTxns.length) return 0;

    const existingRefs = new Set(
      (
        await this.prisma.transaction.findMany({
          where: {
            paystackRef: { in: paystackTxns.map((t) => t.reference) },
          },
          select: { paystackRef: true },
        })
      ).map((t) => t.paystackRef),
    );

    const unreconciled = paystackTxns.filter(
      (t) => !existingRefs.has(t.reference),
    );
    if (!unreconciled.length) return 0;

    const staleOrders = await this.prisma.serviceOrder.findMany({
      where: {
        status: ServiceOrderStatus.PENDING_PAYMENT,
        createdAt: { lt: staleThreshold },
        paystackRef: null,
      },
      include: {
        user: { select: { email: true } },
        items: true,
      },
    });

    const staleRequests = await this.prisma.serviceRequest.findMany({
      where: {
        status: ServiceRequestStatus.INVOICED,
        createdAt: { lt: staleThreshold },
      },
      include: {
        user: { select: { email: true } },
        items: true,
      },
    });

    let count = 0;

    for (const txn of unreconciled) {
      const email = txn.customer?.email?.toLowerCase();
      if (!email) continue;

      const order = staleOrders.find(
        (o) =>
          Math.round(o.total * 100) === txn.amount &&
          (o.user?.email?.toLowerCase() === email ||
            o.guestEmail?.toLowerCase() === email),
      );

      if (order) {
        try {
          await this.settleOrder(order, txn.reference);
          count++;
          this.logger.log(
            `Reconciled order #${order.orderNumber} (${txn.reference})`,
          );
        } catch (err) {
          this.logger.error(
            `Failed to reconcile order #${order.orderNumber}: ${err}`,
          );
        }
        continue;
      }

      const request = staleRequests.find(
        (r) =>
          r.quotedAmount &&
          Math.round(r.quotedAmount * 100) === txn.amount &&
          (r.user?.email?.toLowerCase() === email ||
            r.guestEmail?.toLowerCase() === email),
      );

      if (request) {
        try {
          await this.settleRequest(request, txn.reference);
          count++;
          this.logger.log(
            `Reconciled request #${request.requestNumber} (${txn.reference})`,
          );
        } catch (err) {
          this.logger.error(
            `Failed to reconcile request #${request.requestNumber}: ${err}`,
          );
        }
      }
    }

    return count;
  }

  private async fetchRecentPaystackTransactions(
    since: Date,
  ): Promise<
    { reference: string; amount: number; customer: { email: string } }[]
  > {
    const from = since.toISOString();
    const res = await fetch(
      `https://api.paystack.co/transaction?status=success&from=${encodeURIComponent(from)}&perPage=200`,
      {
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
          'Content-Type': 'application/json',
        },
      },
    );
    if (!res.ok) return [];
    const body = (await res.json()) as {
      data?: {
        reference: string;
        amount: number;
        customer: { email: string };
      }[];
    };
    return body?.data ?? [];
  }

  private async settleOrder(
    order: {
      id: string;
      orderNumber: number;
      total: number;
      userId: string | null;
      companyId: string | null;
    },
    reference: string,
  ) {
    await this.prisma.$transaction([
      this.prisma.serviceOrder.update({
        where: { id: order.id },
        data: {
          status: ServiceOrderStatus.PAID,
          paystackRef: reference,
          paidAt: new Date(),
          events: {
            create: {
              status: ServiceOrderStatus.PAID,
              note: 'Auto-reconciled from Paystack',
            },
          },
        },
      }),
      this.prisma.transaction.create({
        data: {
          amount: order.total,
          description: `On-Demand order #${order.orderNumber} (reconciled)`,
          status: 'Paid',
          type: 'one_time',
          paystackRef: reference,
          companyId: order.companyId ?? '',
        },
      }),
    ]);
  }

  private async settleRequest(
    request: {
      id: string;
      requestNumber: number;
      quotedAmount: number | null;
      userId: string | null;
      companyId: string | null;
    },
    reference: string,
  ) {
    const amount = request.quotedAmount ?? 0;

    const existingInvoice = await this.prisma.invoice.findFirst({
      where: {
        serviceRequestId: request.id,
        status: InvoiceStatus.SENT,
      },
      orderBy: { createdAt: 'desc' },
    });

    const txns: any[] = [
      this.prisma.serviceRequest.update({
        where: { id: request.id },
        data: {
          status: ServiceRequestStatus.PAID,
          events: {
            create: {
              status: ServiceRequestStatus.PAID,
              note: 'Auto-reconciled from Paystack',
            },
          },
        },
      }),
      this.prisma.transaction.create({
        data: {
          amount,
          description: `On-Demand request #${request.requestNumber} (reconciled)`,
          status: 'Paid',
          type: 'one_time',
          paystackRef: reference,
          companyId: request.companyId ?? '',
        },
      }),
    ];

    if (existingInvoice) {
      txns.push(
        this.prisma.invoice.update({
          where: { id: existingInvoice.id },
          data: {
            status: InvoiceStatus.PAID,
            paystackRef: reference,
            paidAt: new Date(),
          },
        }),
      );
    }

    await this.prisma.$transaction(txns);
  }
}
