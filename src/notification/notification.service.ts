import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from 'generated/prisma/client';
import { NotificationType, RecipientType } from './enums/notification-type.enum';
import { QueryNotificationsDto } from './dto/query-notifications.dto';
import { PushService } from './push.service';

interface CreateNotificationInput {
  type: NotificationType;
  title: string;
  message: string;
  recipientType?: RecipientType;
  userId?: string;
  companyId?: string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class NotificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  async create(input: CreateNotificationInput) {
    const created = await this.prisma.notification.create({
      data: {
        type: input.type,
        title: input.title,
        message: input.message,
        recipientType: input.recipientType ?? RecipientType.USER,
        userId: input.userId ?? null,
        companyId: input.companyId ?? null,
        // Fix 1: cast to Prisma.InputJsonValue to satisfy generated types
        metadata: input.metadata
          ? (input.metadata as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      },
    });

    // Fire a mobile push for USER-facing notifications (best-effort, non-blocking).
    if ((input.recipientType ?? RecipientType.USER) === RecipientType.USER) {
      void this.dispatchPush(created.id, created.type, created.title, created.message, input);
    }

    return created;
  }

  /** Resolve the target user(s) for a notification and send them a push. */
  private async dispatchPush(
    notificationId: string,
    type: string,
    title: string,
    message: string,
    input: CreateNotificationInput,
  ) {
    try {
      let userIds: string[] = [];
      if (input.userId) {
        userIds = [input.userId];
      } else if (input.companyId) {
        const users = await this.prisma.user.findMany({
          where: { companyId: input.companyId, isDeleted: false },
          select: { id: true },
        });
        userIds = users.map((u) => u.id);
      }
      if (userIds.length === 0) return;

      const data: Record<string, unknown> = { notificationId, type };
      // Forward the id fields a client uses to deep-link on tap.
      const meta = (input.metadata ?? undefined) as Record<string, unknown> | undefined;
      for (const key of ['ticketId', 'orderId', 'requestId'] as const) {
        const val = meta?.[key];
        if (typeof val === 'string') data[key] = val;
      }

      await this.push.sendToUsers(userIds, { title, body: message, data });
    } catch {
      // Push is best-effort — never let it break notification creation.
    }
  }

  async findForUser(userId: string, companyId: string | null, dto: QueryNotificationsDto) {
    // Fix 2: provide fallback values since DTO fields are optional
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 20;
    const unreadOnly = dto.unreadOnly ?? false;
    const skip = (page - 1) * limit;

    const where = {
      AND: [
        { ...(unreadOnly ? { isRead: false } : {}) },
        {
          OR: [
            { userId },
            ...(companyId ? [{ companyId }] : []),
          ],
        },
      ],
    };

    const [items, total] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.notification.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  async getUnreadCount(userId: string, companyId: string | null) {
    return this.prisma.notification.count({
      where: {
        isRead: false,
        OR: [
          { userId },
          ...(companyId ? [{ companyId }] : []),
        ],
      },
    });
  }

  async markAsRead(id: string, userId: string) {
    return this.prisma.notification.updateMany({
      where: { id, OR: [{ userId }, { companyId: { not: null } }] },
      data: { isRead: true, readAt: new Date() },
    });
  }

  async markAllAsRead(userId: string, companyId: string | null) {
    return this.prisma.notification.updateMany({
      where: {
        isRead: false,
        OR: [
          { userId },
          ...(companyId ? [{ companyId }] : []),
        ],
      },
      data: { isRead: true, readAt: new Date() },
    });
  }

  async remove(id: string, userId: string) {
    return this.prisma.notification.deleteMany({
      where: { id, userId },
    });
  }

  async deleteOlderThan90Days() {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 90);
    return this.prisma.notification.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
  }
}