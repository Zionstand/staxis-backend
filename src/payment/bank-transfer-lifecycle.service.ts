import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma, Transaction } from 'generated/prisma/client';
import { BankTransferReminderEmail } from 'emails/bank-transfer-reminder-email';
import { MailService } from 'src/mail/mail.service';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  AWAITING_TRANSFER,
  bankTransferDetails,
  EXPIRED_TRANSFER,
  readBankTransfer,
  SUBSCRIPTION_PAYMENT,
  transferClosesAt,
  TRANSFER_REMINDER_DAYS_BEFORE_DUE,
} from './bank-transfer.util';
import { readCheckoutSnapshot } from './payment-snapshot.util';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Follows up proforma invoices nobody has paid: one reminder shortly before
 * the due date, then closure a few days after it. Runs once a day, and works
 * from windows rather than exact days so a missed run catches up.
 */
@Injectable()
export class BankTransferLifecycleService {
  private readonly logger = new Logger(BankTransferLifecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_8AM)
  async run() {
    try {
      const result = await this.followUp();
      this.logger.log(
        `Transfer invoices: ${result.reminded} reminded, ${result.closed} closed`,
      );
    } catch (error) {
      this.logger.error(`Transfer invoice follow-up failed: ${String(error)}`);
    }
  }

  async followUp(now = new Date()) {
    const open = await this.prisma.transaction.findMany({
      where: { status: AWAITING_TRANSFER },
      orderBy: { date: 'asc' },
      take: 500,
    });
    const result = { reminded: 0, closed: 0 };
    for (const row of open) {
      try {
        const outcome = await this.followUpOne(row, now);
        if (outcome) result[outcome]++;
      } catch (error) {
        this.logger.error(
          `Transfer invoice ${row.id} follow-up failed: ${String(error)}`,
        );
      }
    }
    return result;
  }

  private async followUpOne(
    row: Transaction,
    now: Date,
  ): Promise<'reminded' | 'closed' | null> {
    const snapshot = readCheckoutSnapshot(row.checkoutSnapshot);
    const transfer = readBankTransfer(row.checkoutSnapshot);
    if (!snapshot || !transfer) return null;
    const dueAt = new Date(transfer.dueAt);
    const closing = now >= transferClosesAt(transfer);
    const reminding =
      !closing &&
      !transfer.remindedAt &&
      now < dueAt &&
      dueAt.getTime() - now.getTime() <=
        TRANSFER_REMINDER_DAYS_BEFORE_DUE * DAY_MS;
    if (!closing && !reminding) return null;

    // Someone who has since paid another way should not be asked again.
    const paidSince = await this.prisma.transaction.findFirst({
      where: {
        companyId: row.companyId,
        status: 'Paid',
        date: { gt: new Date(snapshot.createdAt) },
        ...SUBSCRIPTION_PAYMENT,
      },
      select: { id: true },
    });
    if (reminding && paidSince) return null;

    // Matching the exact snapshot lets one API instance claim the row, so two
    // instances never send the same email.
    const original = row.checkoutSnapshot as Prisma.InputJsonValue;
    const stamped = {
      ...(row.checkoutSnapshot as Record<string, unknown>),
      bankTransfer: {
        ...transfer,
        ...(closing
          ? { expiredAt: now.toISOString() }
          : { remindedAt: now.toISOString() }),
      },
    } as unknown as Prisma.InputJsonValue;
    const claimed = await this.prisma.transaction.updateMany({
      where: {
        id: row.id,
        status: AWAITING_TRANSFER,
        checkoutSnapshot: { equals: original },
      },
      data: {
        checkoutSnapshot: stamped,
        ...(closing ? { status: EXPIRED_TRANSFER } : {}),
      },
    });
    if (claimed.count !== 1) return null;
    if (paidSince) return 'closed';

    const owner = await this.prisma.user.findUnique({
      where: { id: snapshot.ownerUserId },
      select: { email: true, firstName: true, isDeleted: true },
    });
    const origin = process.env.FRONTEND_URL?.split(',')[0]?.trim();
    const sent =
      !!owner &&
      !owner.isDeleted &&
      (await this.mail.sendMail({
        toEmail: owner.email,
        toName: owner.firstName,
        subject: closing
          ? `Invoice ${transfer.code} has closed | Staxis`
          : `Invoice ${transfer.code} is due soon | Staxis`,
        html: BankTransferReminderEmail({
          firstName: owner.firstName,
          code: transfer.code,
          total: snapshot.amount,
          dueAt,
          closed: closing,
          bank: bankTransferDetails(),
          url: origin
            ? new URL(closing ? '/support' : '/billing', origin).toString()
            : null,
        }),
      }));
    if (!sent && reminding && owner && !owner.isDeleted) {
      // Let tomorrow's run try again.
      await this.prisma.transaction.updateMany({
        where: {
          id: row.id,
          status: AWAITING_TRANSFER,
          checkoutSnapshot: { equals: stamped },
        },
        data: { checkoutSnapshot: original },
      });
      return null;
    }
    return closing ? 'closed' : 'reminded';
  }
}
