import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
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
import { NotificationType, RecipientType } from 'src/notification/enums/notification-type.enum';

const ticketSelect = {
  id: true,
  ticketNumber: true,
  subject: true,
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
    private eventEmitter: EventEmitter2
  ) { }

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

    this.emitAdminTicketNotification({
      type: NotificationType.TICKET_CREATED,
      title: `New Ticket #${ticket.ticketNumber}`,
      message: `${user.firstName} ${user.lastName} from ${ticket.company?.name ?? 'an unknown company'} created "${ticket.subject}".`,
      companyId: user.companyId,
      metadata: {
        ticketId: ticket.id,
        ticketNumber: ticket.ticketNumber,
        subject: ticket.subject,
        companyName: ticket.company?.name ?? null,
        category: ticket.category,
        priority: ticket.priority,
        actorUserId: user.id,
        actorName: `${user.firstName} ${user.lastName}`,
      },
    });

    // Notify admins async
    this.notifyAdminsNewTicket(ticket, user, dto.description).catch(() => { });

    return ticket;
  }

  async getUserTickets(
    userId: string,
    status?: TicketStatus,
    search?: string,
  ) {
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

    if (!user?.companyId) {
      throw new ForbiddenException('User has no company');
    }

    const ticket = await this.prisma.ticket.findFirst({
      where: { id: ticketId, companyId: user.companyId },
      select: {
        id: true,
        ticketNumber: true,
        subject: true,
        status: true,
        companyId: true,
        company: { select: { name: true } },
      },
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
    const reopened = ticket.status === 'RESOLVED' || ticket.status === 'CLOSED';

    if (reopened) {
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

    this.emitAdminTicketNotification({
      type: NotificationType.TICKET_MESSAGE_RECEIVED,
      title: reopened
        ? `Ticket #${ticket.ticketNumber} Reopened`
        : `Customer Replied to Ticket #${ticket.ticketNumber}`,
      message: reopened
        ? `${user.firstName} ${user.lastName} replied and reopened "${ticket.subject}".`
        : `${user.firstName} ${user.lastName} replied to "${ticket.subject}".`,
      companyId: ticket.companyId,
      metadata: {
        ticketId,
        ticketNumber: ticket.ticketNumber,
        subject: ticket.subject,
        companyName: ticket.company?.name ?? null,
        body: message.body,
        reopened,
        actorUserId: userId,
        actorName: `${user.firstName} ${user.lastName}`,
      },
    });

    // Notify admins of the customer reply
    this.notifyAdminsUserReply(ticket, user, message.body).catch(() => { });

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
        ...(priority ? { priority: priority as any } : {}),
        ...(search
          ? {
            OR: [
              { subject: { contains: search, mode: 'insensitive' } },
              { company: { name: { contains: search, mode: 'insensitive' } } },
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
        company: { select: { name: true } },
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

    const adminName = `${message.sender.firstName} ${message.sender.lastName}`.trim();
    this.emitAdminTicketNotification({
      type: NotificationType.TICKET_MESSAGE_RECEIVED,
      title: dto.isInternal
        ? `Internal Note Added to Ticket #${ticket.ticketNumber}`
        : `Admin Replied to Ticket #${ticket.ticketNumber}`,
      message: dto.isInternal
        ? `${adminName} added an internal note on "${ticket.subject}".`
        : `${adminName} replied to "${ticket.subject}".`,
      companyId: ticket.companyId,
      excludeUserId: adminId,
      metadata: {
        ticketId,
        ticketNumber: ticket.ticketNumber,
        subject: ticket.subject,
        companyName: ticket.company?.name ?? null,
        body: dto.body,
        isInternal: dto.isInternal ?? false,
        actorUserId: adminId,
        actorName: adminName,
      },
    });

    // Move to IN_PROGRESS if still OPEN
    if (ticket.status === 'OPEN' && !dto.isInternal) {
      await this.prisma.ticket.update({
        where: { id: ticketId },
        data: { status: 'IN_PROGRESS' },
      });
    }

    // Notify subscriber (only for public replies)
    if (!dto.isInternal) {
      this.notifyUserReply(ticket, dto.body).catch(() => { });
    }

    return message;
  }

  async updateTicketStatus(
    adminId: string,
    ticketId: string,
    dto: UpdateTicketStatusDto,
  ) {
    const existing = await this.prisma.ticket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        ticketNumber: true,
        subject: true,
        status: true,
        companyId: true,
        createdById: true,
        assignedToId: true,
        company: { select: { name: true } },
        assignedTo: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });

    if (!existing) {
      throw new NotFoundException('Ticket not found');
    }

    const resolvedAt =
      dto.status === 'RESOLVED' || dto.status === 'CLOSED' ? new Date() : null;

    const updatedTicket = await this.prisma.ticket.update({
      where: { id: ticketId },
      data: {
        status: dto.status,
        resolvedAt,
        ...(dto.assignedToId !== undefined
          ? { assignedToId: dto.assignedToId || null }
          : {}),
      },
      select: {
        id: true,
        ticketNumber: true,
        subject: true,
        status: true,
        companyId: true,
        createdById: true,
        assignedToId: true,
        company: { select: { name: true } },
        assignedTo: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });

    const [adminActor] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: adminId },
        select: { firstName: true, lastName: true },
      }),
    ]);

    const statusChanged = existing.status !== updatedTicket.status;
    const assigneeChanged =
      dto.assignedToId !== undefined &&
      existing.assignedToId !== (dto.assignedToId || null);

    if (statusChanged) {
      this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
        type: NotificationType.TICKET_STATUS_CHANGED,
        title: 'Ticket Status Updated',
        message: `Ticket #${updatedTicket.ticketNumber} status changed to ${dto.status}.`,
        userId: updatedTicket.createdById,
        companyId: updatedTicket.companyId,
        recipientType: RecipientType.USER,
        metadata: { ticketId, status: dto.status },
      });
    }

    const adminName =
      adminActor?.firstName && adminActor?.lastName
        ? `${adminActor.firstName} ${adminActor.lastName}`
        : 'An admin';

    const assignmentLabel =
      updatedTicket.assignedToId && updatedTicket.assignedTo
        ? `${updatedTicket.assignedTo.firstName} ${updatedTicket.assignedTo.lastName}`
        : 'Unassigned';

    const changeSummary = [
      ...(statusChanged ? [`status changed to ${updatedTicket.status}`] : []),
      ...(assigneeChanged ? [`assignee changed to ${assignmentLabel}`] : []),
    ];

    this.emitAdminTicketNotification({
      type:
        assigneeChanged && !statusChanged
          ? NotificationType.TICKET_ASSIGNED
          : NotificationType.TICKET_STATUS_CHANGED,
      title:
        assigneeChanged && !statusChanged
          ? `Ticket #${updatedTicket.ticketNumber} Assignment Updated`
          : `Ticket #${updatedTicket.ticketNumber} Updated`,
      message: changeSummary.length
        ? `${adminName} ${changeSummary.join(' and ')} on "${updatedTicket.subject}".`
        : `${adminName} updated "${updatedTicket.subject}".`,
      companyId: updatedTicket.companyId,
      excludeUserId: adminId,
      metadata: {
        ticketId,
        ticketNumber: updatedTicket.ticketNumber,
        subject: updatedTicket.subject,
        companyName: updatedTicket.company?.name ?? null,
        status: updatedTicket.status,
        assignedToId: updatedTicket.assignedToId,
        assignedToName:
          updatedTicket.assignedToId && updatedTicket.assignedTo
            ? assignmentLabel
            : null,
        actorUserId: adminId,
        actorName: adminName,
      },
    });

    return updatedTicket;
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

  private async notifyAdminsUserReply(ticket: any, user: any, body: string) {
    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN', isDeleted: false },
      select: { email: true, firstName: true, lastName: true },
    });

    const html = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h2 style="color:#111">Customer replied on Ticket #${ticket.ticketNumber}</h2>
        <p><strong>Subject:</strong> ${ticket.subject}</p>
        <p><strong>From:</strong> ${user.firstName} ${user.lastName} (${user.email})</p>
        <hr/>
        <p style="white-space:pre-wrap">${body}</p>
        <p style="margin-top:24px">
          <a href="${process.env.FRONTEND_URL}/a/tickets/${ticket.id}"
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

  private async notifyAdminsNewTicket(ticket: any, user: any, description: string) {
    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN', isDeleted: false },
      select: { email: true, firstName: true, lastName: true },
    });

    const html = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h2 style="color:#111">New Support Ticket #${ticket.ticketNumber}</h2>
        <p><strong>Subject:</strong> ${ticket.subject}</p>
        <p><strong>From:</strong> ${user.firstName} ${user.lastName} (${user.email})</p>
        <p><strong>Company:</strong> ${ticket.company?.name ?? '—'}</p>
        <p><strong>Priority:</strong> ${ticket.priority}</p>
        <p><strong>Category:</strong> ${ticket.category}</p>
        <hr/>
        <p style="white-space:pre-wrap">${description}</p>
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

  private async notifyUserReply(ticket: any, body: string) {
    const html = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h2 style="color:#111">New reply on your ticket #${ticket.ticketNumber}</h2>
        <p><strong>Subject:</strong> ${ticket.subject}</p>
        <hr/>
        <p style="white-space:pre-wrap">${body}</p>
        <p style="margin-top:24px">
          <a href="${process.env.FRONTEND_URL}/support/${ticket.id}"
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

  private emitAdminTicketNotification({
    type,
    title,
    message,
    companyId,
    excludeUserId,
    metadata,
  }: {
    type: NotificationType;
    title: string;
    message: string;
    companyId?: string | null;
    excludeUserId?: string;
    metadata?: Record<string, unknown>;
  }) {
    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type,
      title,
      message,
      companyId: companyId ?? undefined,
      recipientType: RecipientType.ADMIN,
      excludeUserId,
      metadata,
    });
  }
}
