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
  metadata?: Record<string, unknown>;
}

@Injectable()
export class NotificationService {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: CreateNotificationInput) {
    return this.prisma.notification.create({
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