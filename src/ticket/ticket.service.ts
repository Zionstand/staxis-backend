import type { Prisma, User, Ticket } from 'generated/prisma/client';
import type { Priority } from 'generated/prisma/enums';
type TicketWithCompany = Prisma.TicketGetPayload<{
  select: typeof ticketSelect;
}>;
type TicketWithCreator = Prisma.TicketGetPayload<{
  select: {
    id: true;
    ticketNumber: true;
    subject: true;
    createdBy: {
      select: { firstName: true; lastName: true; email: true };
    };
  };
}>;
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { primaryFrontendUrl } from 'src/utils/frontend-url';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { TicketStatus } from 'generated/prisma/enums';
import {
  CreateTicketDto,
  ReplyTicketDto,
  UpdateTicketStatusDto,
} from './dto/ticket.dto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NOTIFICATION_EVENTS } from 'src/notification/events/notification.events';
import {
  NotificationType,
  RecipientType,
} from 'src/notification/enums/notification-type.enum';

const ticketSelect = {
  id: true,
  ticketNumber: true,
  subject: true,
  description: true,
  category: true,
  priority: true,
  status: true,
  resolvedAt: true,
  createdAt: true,
  updatedAt: true,
  company: { select: { id: true, name: true } },
  createdBy: {
    select: { id: true, firstName: true, lastName: true, email: true },
  },
  assignedTo: {
    select: { id: true, firstName: true, lastName: true, email: true },
  },
};

@Injectable()
export class TicketService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private eventEmitter: EventEmitter2,
  ) {}

  // ─── Subscriber ────────────────────────────────────────────────────────────

  async createTicket(userId: string, dto: CreateTicketDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        companyId: true,
      },
    });
    if (!user?.companyId) {
      throw new ForbiddenException('User has no company');
    }

    const ticket = await this.prisma.ticket.create({
      data: {
        subject: dto.subject,
        description: dto.description,
        category: dto.category ?? 'GENERAL',
        priority: dto.priority ?? 'LOW',
        companyId: user.companyId,
        createdById: userId,
      },
      select: ticketSelect,
    });

    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.TICKET_CREATED,
      title: 'Support Ticket Created',
      message: `Your ticket #${ticket.ticketNumber} "${ticket.subject}" has been submitted.`,
      userId,
      companyId: user.companyId,
      recipientType: RecipientType.USER,
      metadata: { ticketId: ticket.id, ticketNumber: ticket.ticketNumber },
    });

    // Notify admins async
    this.notifyAdminsNewTicket(ticket, user).catch(() => {});

    return ticket;
  }

  async getUserTickets(userId: string, status?: TicketStatus, search?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });

    return this.prisma.ticket.findMany({
      where: {
        companyId: user?.companyId ?? '__none__',
        ...(status ? { status } : {}),
        ...(search
          ? {
              OR: [
                { subject: { contains: search, mode: 'insensitive' } },
                { description: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      select: ticketSelect,
      orderBy: { createdAt: 'desc' },
    });
  }

  async getUserTicketDetail(userId: string, ticketId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });

    const ticket = await this.prisma.ticket.findFirst({
      where: { id: ticketId, companyId: user?.companyId ?? '__none__' },
      include: {
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        assignedTo: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        company: { select: { id: true, name: true } },
        messages: {
          where: { isInternal: false },
          orderBy: { createdAt: 'asc' },
          include: {
            sender: {
              select: { id: true, firstName: true, lastName: true, role: true },
            },
          },
        },
      },
    });

    if (!ticket) throw new NotFoundException('Ticket not found');
    return ticket;
  }

  async replyToTicket(userId: string, ticketId: string, dto: ReplyTicketDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        companyId: true,
        firstName: true,
        lastName: true,
        email: true,
        role: true,
      },
    });

    const ticket = await this.prisma.ticket.findFirst({
      where: { id: ticketId, companyId: user?.companyId ?? '__none__' },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');

    const message = await this.prisma.ticketMessage.create({
      data: {
        body: dto.body,
        isInternal: false,
        senderType: 'USER',
        ticketId,
        senderId: userId,
      },
      include: {
        sender: {
          select: { id: true, firstName: true, lastName: true, role: true },
        },
      },
    });

    // Bump ticket to OPEN if it was resolved/closed and user replies
    if (ticket.status === 'RESOLVED' || ticket.status === 'CLOSED') {
      await this.prisma.ticket.update({
        where: { id: ticketId },
        data: { status: 'OPEN', resolvedAt: null },
      });
    } else {
      await this.prisma.ticket.update({
        where: { id: ticketId },
        data: { updatedAt: new Date() },
      });
    }

    // Notify admins of the customer reply
    this.notifyAdminsUserReply(ticket, user, message.body).catch(() => {});

    return message;
  }

  // ─── Admin ──────────────────────────────────────────────────────────────────

  async getAdminTickets(
    status?: TicketStatus,
    priority?: string,
    search?: string,
  ) {
    return this.prisma.ticket.findMany({
      where: {
        ...(status ? { status } : {}),
        ...(priority ? { priority: priority as Priority } : {}),
        ...(search
          ? {
              OR: [
                { subject: { contains: search, mode: 'insensitive' } },
                {
                  company: { name: { contains: search, mode: 'insensitive' } },
                },
                {
                  createdBy: {
                    OR: [
                      {
                        firstName: { contains: search, mode: 'insensitive' },
                      },
                      { lastName: { contains: search, mode: 'insensitive' } },
                      { email: { contains: search, mode: 'insensitive' } },
                    ],
                  },
                },
              ],
            }
          : {}),
      },
      select: ticketSelect,
      orderBy: { createdAt: 'desc' },
    });
  }

  async getAdminTicketDetail(ticketId: string) {
    const ticket = await this.prisma.ticket.findUnique({
      where: { id: ticketId },
      include: {
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        assignedTo: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        company: { select: { id: true, name: true } },
        messages: {
          orderBy: { createdAt: 'asc' },
          include: {
            sender: {
              select: { id: true, firstName: true, lastName: true, role: true },
            },
          },
        },
      },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    return ticket;
  }

  async adminReply(adminId: string, ticketId: string, dto: ReplyTicketDto) {
    const ticket = await this.prisma.ticket.findUnique({
      where: { id: ticketId },
      include: {
        createdBy: { select: { firstName: true, lastName: true, email: true } },
      },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');

    const message = await this.prisma.ticketMessage.create({
      data: {
        body: dto.body,
        isInternal: dto.isInternal ?? false,
        senderType: 'ADMIN',
        ticketId,
        senderId: adminId,
      },
      include: {
        sender: {
          select: { id: true, firstName: true, lastName: true, role: true },
        },
      },
    });

    if (!dto.isInternal) {
      this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
        type: NotificationType.TICKET_MESSAGE_RECEIVED,
        title: 'New Reply on Your Ticket',
        message: `An admin replied to your ticket #${ticket.ticketNumber}.`,
        userId: ticket.createdById,
        companyId: ticket.companyId,
        recipientType: RecipientType.USER,
        metadata: { ticketId, ticketNumber: ticket.ticketNumber },
      });
    }

    // Move to IN_PROGRESS if still OPEN
    if (ticket.status === 'OPEN' && !dto.isInternal) {
      await this.prisma.ticket.update({
        where: { id: ticketId },
        data: { status: 'IN_PROGRESS' },
      });
    }

    // Notify subscriber (only for public replies)
    if (!dto.isInternal) {
      this.notifyUserReply(ticket, dto.body).catch(() => {});
    }

    return message;
  }

  async updateTicketStatus(ticketId: string, dto: UpdateTicketStatusDto) {
    const resolvedAt =
      dto.status === 'RESOLVED' || dto.status === 'CLOSED' ? new Date() : null;

    const updated = await this.prisma.ticket.update({
      where: { id: ticketId },
      data: {
        status: dto.status,
        resolvedAt,
        ...(dto.assignedToId !== undefined
          ? { assignedToId: dto.assignedToId || null }
          : {}),
      },
      select: ticketSelect,
    });

    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.TICKET_STATUS_CHANGED,
      title: 'Ticket Status Updated',
      message: `Ticket #${updated.ticketNumber} status changed to ${dto.status}.`,
      userId: updated.createdBy.id,
      companyId: updated.company.id,
      recipientType: RecipientType.USER,
      metadata: { ticketId, status: dto.status },
    });

    // Email the subscriber about the status change
    this.notifyUserStatusChange(updated, dto.status).catch(() => {});

    return updated;
  }

  /**
   * Auto-close tickets with no activity for the given number of hours.
   * Targets OPEN / IN_PROGRESS / ON_HOLD / RESOLVED tickets whose `updatedAt`
   * (last reply or status change) is older than the cutoff. Each closed ticket
   * fires the in-app notification and emails the subscriber.
   * Returns the number of tickets closed.
   */
  async autoCloseStaleTickets(inactiveHours = 72): Promise<number> {
    const cutoff = new Date(Date.now() - inactiveHours * 60 * 60 * 1000);

    const stale = await this.prisma.ticket.findMany({
      where: {
        status: { in: ['OPEN', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED'] },
        updatedAt: { lte: cutoff },
      },
      select: ticketSelect,
    });

    for (const ticket of stale) {
      await this.prisma.ticket.update({
        where: { id: ticket.id },
        data: { status: 'CLOSED', resolvedAt: new Date() },
      });

      this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
        type: NotificationType.TICKET_STATUS_CHANGED,
        title: 'Ticket Closed',
        message: `Ticket #${ticket.ticketNumber} was automatically closed after ${inactiveHours} hours of inactivity.`,
        userId: ticket.createdBy.id,
        companyId: ticket.company.id,
        recipientType: RecipientType.USER,
        metadata: { ticketId: ticket.id, status: 'CLOSED', auto: true },
      });

      await this.notifyUserStatusChange(ticket, 'CLOSED').catch(() => {});
    }

    return stale.length;
  }

  // ─── Stats ──────────────────────────────────────────────────────────────────

  async getAdminStats() {
    const [open, inProgress, onHold, resolved] = await Promise.all([
      this.prisma.ticket.count({ where: { status: 'OPEN' } }),
      this.prisma.ticket.count({ where: { status: 'IN_PROGRESS' } }),
      this.prisma.ticket.count({ where: { status: 'ON_HOLD' } }),
      this.prisma.ticket.count({ where: { status: 'RESOLVED' } }),
    ]);
    return { open, inProgress, onHold, resolved };
  }

  async getUserOpenTicketsCount(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    return this.prisma.ticket.count({
      where: {
        companyId: user?.companyId ?? '__none__',
        status: { in: ['OPEN', 'IN_PROGRESS', 'ON_HOLD'] },
      },
    });
  }

  // ─── Email helpers ───────────────────────────────────────────────────────────

  private async notifyAdminsUserReply(
    ticket: Ticket,
    user: Pick<User, 'firstName' | 'lastName' | 'email'> | null,
    body: string,
  ) {
    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN', isDeleted: false },
      select: { email: true, firstName: true, lastName: true },
    });

    const html = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h2 style="color:#111">Customer replied on Ticket #${ticket.ticketNumber}</h2>
        <p><strong>Subject:</strong> ${ticket.subject}</p>
        <p><strong>From:</strong> ${user?.firstName} ${user?.lastName} (${user?.email})</p>
        <hr/>
        <p style="white-space:pre-wrap">${body}</p>
        <p style="margin-top:24px">
          <a href="${primaryFrontendUrl()}/a/tickets/${ticket.id}"
             style="background:#e11d48;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold">
            View Ticket
          </a>
        </p>
      </div>`;

    for (const admin of admins) {
      await this.mail.sendMail({
        toEmail: admin.email,
        toName: `${admin.firstName} ${admin.lastName}`,
        subject: `[Ticket #${ticket.ticketNumber}] Customer replied: ${ticket.subject}`,
        html,
      });
    }
  }

  private async notifyAdminsNewTicket(
    ticket: TicketWithCompany,
    user: Pick<User, 'firstName' | 'lastName' | 'email'> | null,
  ) {
    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN', isDeleted: false },
      select: { email: true, firstName: true, lastName: true },
    });

    const html = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h2 style="color:#111">New Support Ticket #${ticket.ticketNumber}</h2>
        <p><strong>Subject:</strong> ${ticket.subject}</p>
        <p><strong>From:</strong> ${user?.firstName} ${user?.lastName} (${user?.email})</p>
        <p><strong>Company:</strong> ${ticket.company?.name ?? '—'}</p>
        <p><strong>Priority:</strong> ${ticket.priority}</p>
        <p><strong>Category:</strong> ${ticket.category}</p>
        <hr/>
        <p style="white-space:pre-wrap">${ticket.description}</p>
      </div>`;

    for (const admin of admins) {
      await this.mail.sendMail({
        toEmail: admin.email,
        toName: `${admin.firstName} ${admin.lastName}`,
        subject: `[Ticket #${ticket.ticketNumber}] ${ticket.subject}`,
        html,
      });
    }
  }

  private async notifyUserStatusChange(
    ticket: TicketWithCreator,
    status: TicketStatus,
  ) {
    const STATUS_LABELS: Record<string, string> = {
      OPEN: 'Open',
      IN_PROGRESS: 'In Progress',
      ON_HOLD: 'On Hold',
      RESOLVED: 'Resolved',
      CLOSED: 'Closed',
    };
    const label = STATUS_LABELS[status] ?? status;

    const html = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h2 style="color:#111">Your ticket #${ticket.ticketNumber} is now ${label}</h2>
        <p><strong>Subject:</strong> ${ticket.subject}</p>
        <p>The status of your support ticket has been updated to <strong>${label}</strong>.</p>
        <p style="margin-top:24px">
          <a href="${primaryFrontendUrl()}/support/${ticket.id}"
             style="background:#e11d48;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold">
            View Ticket
          </a>
        </p>
      </div>`;

    await this.mail.sendMail({
      toEmail: ticket.createdBy.email,
      toName: `${ticket.createdBy.firstName} ${ticket.createdBy.lastName}`,
      subject: `[Ticket #${ticket.ticketNumber}] Status updated: ${label}`,
      html,
    });
  }

  private async notifyUserReply(ticket: TicketWithCreator, body: string) {
    const html = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h2 style="color:#111">New reply on your ticket #${ticket.ticketNumber}</h2>
        <p><strong>Subject:</strong> ${ticket.subject}</p>
        <hr/>
        <p style="white-space:pre-wrap">${body}</p>
        <p style="margin-top:24px">
          <a href="${primaryFrontendUrl()}/support/${ticket.id}"
             style="background:#e11d48;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold">
            View Ticket
          </a>
        </p>
      </div>`;

    await this.mail.sendMail({
      toEmail: ticket.createdBy.email,
      toName: `${ticket.createdBy.firstName} ${ticket.createdBy.lastName}`,
      subject: `[Ticket #${ticket.ticketNumber}] New reply: ${ticket.subject}`,
      html,
    });
  }
}
