import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from 'src/prisma/prisma.service';
import { DataRequestStatus } from 'generated/prisma/enums';
import { CreateDataRequestDto } from './dto/data-rights.dto';

// Rights requests (access, erasure...) and the retention clock on closed accounts.
// A request is logged with a due date so none is lost; an export gathers what we hold about
// one person; an erasure removes their personal details but keeps what the law makes us keep
// (invoices and payment records), tied to an anonymous account.

// The privacy policy promises an answer within 30 days.
export const RESPONSE_DAYS = 30;
// The privacy policy keeps account data for 12 months after closure.
export const RETENTION_MONTHS = 12;
const ERASED_DOMAIN = 'erased.invalid';
const DAY = 86_400_000;

@Injectable()
export class DataRightsService {
  private readonly log = new Logger(DataRightsService.name);
  constructor(private prisma: PrismaService) {}

  async createRequest(dto: CreateDataRequestDto, handledById: string) {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    });
    const receivedAt = new Date();
    return this.prisma.dataRequest.create({
      data: {
        type: dto.type,
        requesterEmail: email,
        userId: user?.id ?? null,
        note: dto.note?.trim() || null,
        receivedAt,
        dueAt: new Date(receivedAt.getTime() + RESPONSE_DAYS * DAY),
        handledById,
      },
    });
  }

  list(status?: DataRequestStatus) {
    return this.prisma.dataRequest.findMany({
      where: status ? { status } : undefined,
      orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
      take: 200,
    });
  }

  requestFor(id: string) {
    return this.open(id);
  }

  private async open(id: string) {
    const req = await this.prisma.dataRequest.findUnique({ where: { id } });
    if (!req) throw new NotFoundException('Request not found');
    return req;
  }

  // Everything we hold about the person, without secrets (password hash, tokens, codes).
  async exportFor(requestId: string) {
    const req = await this.open(requestId);
    if (!req.userId) {
      // No account: guests may still appear on quotes and orders under this email.
      return {
        request: this.summary(req),
        account: null,
        ...(await this.guestRecords(req.requesterEmail)),
      };
    }
    const user = await this.prisma.user.findUnique({
      where: { id: req.userId },
      select: {
        id: true,
        email: true,
        username: true,
        firstName: true,
        lastName: true,
        phoneNumber: true,
        address: true,
        city: true,
        state: true,
        country: true,
        gender: true,
        dob: true,
        image: true,
        provider: true,
        role: true,
        emailVerified: true,
        onboardingCompleted: true,
        marketingOptOut: true,
        isDeleted: true,
        deletedAt: true,
        createdAt: true,
        updatedAt: true,
        company: {
          select: {
            id: true,
            name: true,
            websiteUrl: true,
            rcNumber: true,
            industry: true,
            companySize: true,
            address: true,
            city: true,
            state: true,
            country: true,
            companyPhone: true,
          },
        },
      },
    });
    if (!user) throw new NotFoundException('Account no longer exists');
    const [tickets, notifications, transactions, dripEmails] =
      await Promise.all([
        this.prisma.ticket.findMany({
          where: { createdById: user.id },
          select: {
            ticketNumber: true,
            subject: true,
            description: true,
            category: true,
            status: true,
            createdAt: true,
            messages: {
              where: { isInternal: false },
              select: { body: true, senderType: true, createdAt: true },
              orderBy: { createdAt: 'asc' },
            },
          },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.notification.findMany({
          where: { userId: user.id },
          select: { type: true, title: true, message: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 500,
        }),
        user.company
          ? this.prisma.transaction.findMany({
              where: { companyId: user.company.id },
              select: {
                amount: true,
                description: true,
                status: true,
                date: true,
                type: true,
                paystackRef: true,
              },
              orderBy: { date: 'asc' },
            })
          : Promise.resolve([]),
        this.prisma.dripEmailLog.findMany({ where: { userId: user.id } }),
      ]);
    return {
      request: this.summary(req),
      account: user,
      tickets,
      notifications,
      transactions,
      marketingEmailsSent: dripEmails.length,
      ...(await this.guestRecords(user.email, user.id)),
    };
  }

  private summary(r: {
    id: string;
    type: string;
    requesterEmail: string;
    receivedAt: Date;
    dueAt: Date;
  }) {
    return {
      id: r.id,
      type: r.type,
      requesterEmail: r.requesterEmail,
      receivedAt: r.receivedAt,
      dueAt: r.dueAt,
      exportedAt: new Date(),
    };
  }

  // Quotes, orders and audit-tool submissions carry the person's contact details directly.
  private async guestRecords(email: string, userId?: string) {
    const guest = { equals: email, mode: 'insensitive' as const };
    const [serviceRequests, serviceOrders, auditSubmissions] =
      await Promise.all([
        this.prisma.serviceRequest.findMany({
          where: {
            OR: [{ guestEmail: guest }, ...(userId ? [{ userId }] : [])],
          },
          select: {
            id: true,
            guestName: true,
            guestEmail: true,
            guestPhone: true,
            guestCompany: true,
            createdAt: true,
          },
        }),
        this.prisma.serviceOrder.findMany({
          where: {
            OR: [{ guestEmail: guest }, ...(userId ? [{ userId }] : [])],
          },
          select: {
            id: true,
            guestName: true,
            guestEmail: true,
            guestPhone: true,
            guestCompany: true,
            createdAt: true,
          },
        }),
        this.prisma.auditSubmission.findMany({
          where: { email: guest },
          select: {
            id: true,
            name: true,
            email: true,
            company: true,
            role: true,
            phone: true,
            createdAt: true,
          },
        }),
      ]);
    return { serviceRequests, serviceOrders, auditSubmissions };
  }

  // Removes the person's personal details. Invoices, orders and payment records stay (the law
  // makes us keep them) and point at an anonymous account.
  async erase(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        erasedAt: true,
        admin: { select: { id: true } },
      },
    });
    if (!user) throw new NotFoundException('Account not found');
    if (user.erasedAt) return { alreadyErased: true };
    if (user.admin) {
      throw new ConflictException(
        'Remove this person from the admin team before erasing their account',
      );
    }
    const email = user.email;
    const now = new Date();
    const guest = { equals: email, mode: 'insensitive' as const };
    const anon = {
      guestName: 'Erased',
      guestEmail: null,
      guestPhone: null,
      guestCompany: null,
    };
    const [, push, notes, reqs, orders, leads] = await this.prisma.$transaction(
      [
        this.prisma.user.update({
          where: { id: userId },
          data: {
            email: `erased-${userId}@${ERASED_DOMAIN}`,
            username: `erased-${userId}`,
            firstName: 'Erased',
            lastName: 'User',
            password: null,
            refreshToken: null,
            sessionVersion: { increment: 1 },
            googleId: null,
            image: null,
            phoneNumber: null,
            address: null,
            city: null,
            state: null,
            country: null,
            gender: null,
            dob: null,
            resetOTP: null,
            resetOTPExpiry: null,
            verificationCode: null,
            marketingOptOut: true,
            isDeleted: true,
            deletedAt: now,
            erasedAt: now,
          },
        }),
        this.prisma.pushToken.deleteMany({ where: { userId } }),
        this.prisma.notification.deleteMany({ where: { userId } }),
        this.prisma.serviceRequest.updateMany({
          where: { guestEmail: guest },
          data: anon,
        }),
        this.prisma.serviceOrder.updateMany({
          where: { guestEmail: guest },
          data: anon,
        }),
        this.prisma.auditSubmission.deleteMany({ where: { email: guest } }),
      ],
    );
    return {
      erased: true,
      removed: {
        pushTokens: push.count,
        notifications: notes.count,
        auditSubmissions: leads.count,
      },
      anonymised: { serviceRequests: reqs.count, serviceOrders: orders.count },
    };
  }

  async complete(
    id: string,
    status: 'COMPLETED' | 'REFUSED',
    note: string | undefined,
    handledById: string,
  ) {
    const req = await this.open(id);
    if (req.status !== 'OPEN')
      throw new BadRequestException('This request is already closed');
    return this.prisma.dataRequest.update({
      where: { id },
      data: {
        status,
        completedAt: new Date(),
        handledById,
        ...(note ? { note } : {}),
      },
    });
  }

  // Closed accounts are erased once the retention period has passed. The closure date is
  // deletedAt; accounts closed before it existed fall back to the last update.
  @Cron('0 3 * * *', { timeZone: 'Africa/Lagos' })
  async runRetention() {
    try {
      const n = await this.purgeExpired(new Date());
      if (n > 0) this.log.log(`Erased ${n} closed account(s) past retention`);
    } catch (err) {
      this.log.error(`Retention run failed: ${err}`);
    }
  }

  async purgeExpired(now: Date): Promise<number> {
    const cutoff = new Date(now);
    cutoff.setUTCMonth(cutoff.getUTCMonth() - RETENTION_MONTHS);
    const due = await this.prisma.user.findMany({
      where: {
        isDeleted: true,
        erasedAt: null,
        admin: { is: null },
        OR: [
          { deletedAt: { lt: cutoff } },
          { deletedAt: null, updatedAt: { lt: cutoff } },
        ],
      },
      select: { id: true },
      take: 200,
    });
    let n = 0;
    for (const u of due) {
      try {
        await this.erase(u.id);
        n++;
      } catch (err) {
        this.log.warn(`Could not erase ${u.id}: ${err}`);
      }
    }
    return n;
  }
}
