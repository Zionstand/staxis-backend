import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from 'generated/prisma/client';
import { NotificationType, RecipientType } from './enums/notification-type.enum';
import { QueryNotificationsDto } from './dto/query-notifications.dto';

interface CreateNotificationInput {
  type: NotificationType;
  title: string;
  message: string;
  recipientType?: RecipientType;
  userId?: string;
  companyId?: string;
  excludeUserId?: string;
  metadata?: Record<string, unknown>;
}

interface NotificationViewer {
  id: string;
  role: string;
  companyId?: string | null;
}

@Injectable()
export class NotificationService {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: CreateNotificationInput) {
    const recipientType = input.recipientType ?? RecipientType.USER;
    const metadata = input.metadata
      ? (input.metadata as Prisma.InputJsonValue)
      : Prisma.JsonNull;

    if (recipientType === RecipientType.ADMIN && !input.userId) {
      const adminRecipients = await this.prisma.user.findMany({
        where: {
          role: 'ADMIN',
          isDeleted: false,
          ...(input.excludeUserId ? { id: { not: input.excludeUserId } } : {}),
        },
        select: { id: true },
      });

      if (!adminRecipients.length) {
        return { count: 0 };
      }

      return this.prisma.notification.createMany({
        data: adminRecipients.map((admin) => ({
          type: input.type,
          title: input.title,
          message: input.message,
          recipientType,
          userId: admin.id,
          companyId: input.companyId ?? null,
          metadata,
        })),
      });
    }

    if (
      recipientType === RecipientType.ADMIN &&
      input.userId &&
      input.excludeUserId === input.userId
    ) {
      return null;
    }

    return this.prisma.notification.create({
      data: {
        type: input.type,
        title: input.title,
        message: input.message,
        recipientType,
        userId: input.userId ?? null,
        companyId: input.companyId ?? null,
        metadata,
      },
    });
  }

  async findForUser(user: NotificationViewer, dto: QueryNotificationsDto) {
    // Fix 2: provide fallback values since DTO fields are optional
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 20;
    const unreadOnly = dto.unreadOnly ?? false;
    const skip = (page - 1) * limit;
    const where: Prisma.NotificationWhereInput = {
      ...this.buildAudienceWhere(user),
      ...(unreadOnly ? { isRead: false } : {}),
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

  async getUnreadCount(user: NotificationViewer) {
    return this.prisma.notification.count({
      where: { ...this.buildAudienceWhere(user), isRead: false },
    });
  }

  async markAsRead(id: string, user: NotificationViewer) {
    return this.prisma.notification.updateMany({
      where: { id, ...this.buildAudienceWhere(user) },
      data: { isRead: true, readAt: new Date() },
    });
  }

  async markAllAsRead(user: NotificationViewer) {
    return this.prisma.notification.updateMany({
      where: { ...this.buildAudienceWhere(user), isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
  }

  async remove(id: string, user: NotificationViewer) {
    return this.prisma.notification.deleteMany({
      where: {
        id,
        recipientType:
          user.role === 'ADMIN' ? RecipientType.ADMIN : RecipientType.USER,
        userId: user.id,
      },
    });
  }

  async deleteOlderThan90Days() {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 90);
    return this.prisma.notification.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
  }

  private buildAudienceWhere(user: NotificationViewer): Prisma.NotificationWhereInput {
    if (user.role === 'ADMIN') {
      return {
        recipientType: RecipientType.ADMIN,
        userId: user.id,
      };
    }

    return {
      recipientType: RecipientType.USER,
      OR: [
        { userId: user.id },
        ...(user.companyId ? [{ companyId: user.companyId }] : []),
      ],
    };
  }
}
