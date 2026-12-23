import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { PushService } from './push.service';
import { PrismaService } from 'src/prisma/prisma.service';
import type { AuthenticatedUser } from 'src/auth/authenticated-request';

jest.mock('expo-server-sdk', () => ({
  Expo: class {
    static isExpoPushToken = jest.fn().mockReturnValue(true);
    chunkPushNotifications = jest.fn().mockReturnValue([]);
    sendPushNotificationsAsync = jest.fn().mockResolvedValue([]);
  },
}));
jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

describe('Notification & Push cross-tenant / cross-user IDOR protection', () => {
  const prisma = {
    notification: {
      updateMany: jest.fn(),
    },
    pushToken: {
      deleteMany: jest.fn(),
    },
  };

  let notificationService: NotificationService;
  let pushService: PushService;
  let controller: NotificationController;

  beforeEach(() => {
    jest.resetAllMocks();
    pushService = new PushService(prisma as unknown as PrismaService);
    notificationService = new NotificationService(
      prisma as unknown as PrismaService,
      pushService,
    );
    controller = new NotificationController(notificationService, pushService);
  });

  it('scopes markAsRead strictly to caller userId or caller companyId (never companyId: { not: null })', async () => {
    prisma.notification.updateMany.mockResolvedValue({ count: 0 });

    await notificationService.markAsRead('notif-1', 'user-a', 'company-a');

    expect(prisma.notification.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'notif-1',
        OR: [{ userId: 'user-a' }, { companyId: 'company-a' }],
      },
      data: { isRead: true, readAt: expect.any(Date) as unknown },
    });
  });

  it('scopes markAsRead strictly to caller userId when caller has no companyId', async () => {
    prisma.notification.updateMany.mockResolvedValue({ count: 0 });

    await notificationService.markAsRead('notif-2', 'user-solo', null);

    expect(prisma.notification.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'notif-2',
        OR: [{ userId: 'user-solo' }],
      },
      data: { isRead: true, readAt: expect.any(Date) as unknown },
    });
  });

  it('controller.markAsRead forwards user.companyId ?? null to service', async () => {
    prisma.notification.updateMany.mockResolvedValue({ count: 1 });
    const caller = {
      id: 'user-a',
      companyId: 'company-a',
    } as AuthenticatedUser;

    await controller.markAsRead('notif-1', caller);

    expect(prisma.notification.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'notif-1',
        OR: [{ userId: 'user-a' }, { companyId: 'company-a' }],
      },
      data: { isRead: true, readAt: expect.any(Date) as unknown },
    });
  });

  it('scopes PushService.removeToken strictly to { token, userId }', async () => {
    prisma.pushToken.deleteMany.mockResolvedValue({ count: 0 });
    const caller = { id: 'user-a' } as AuthenticatedUser;

    await controller.removePushToken(caller, {
      token: 'ExponentPushToken[victim-token]',
    });

    expect(prisma.pushToken.deleteMany).toHaveBeenCalledWith({
      where: {
        token: 'ExponentPushToken[victim-token]',
        userId: 'user-a',
      },
    });
  });
});
