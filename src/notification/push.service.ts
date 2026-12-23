import { Injectable, Logger } from '@nestjs/common';
import { Expo, ExpoPushMessage } from 'expo-server-sdk';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  // Reads EXPO_ACCESS_TOKEN from the environment if present (optional).
  private readonly expo = new Expo({
    accessToken: process.env.EXPO_ACCESS_TOKEN,
  });

  constructor(private readonly prisma: PrismaService) {}

  /** Register (or move) an Expo push token for a user's device. */
  async registerToken(userId: string, token: string, platform?: string) {
    if (!Expo.isExpoPushToken(token)) return { ok: false };
    await this.prisma.pushToken.upsert({
      where: { token },
      create: { token, platform: platform ?? null, userId },
      update: { userId, platform: platform ?? null },
    });
    return { ok: true };
  }

  /** Remove a token (called on sign-out). */
  async removeToken(userId: string, token: string) {
    await this.prisma.pushToken.deleteMany({ where: { token, userId } });
    return { ok: true };
  }

  /**
   * Send a diagnostic push to the caller's own devices and report how many
   * tokens are registered — lets the mobile app confirm the full delivery path
   * (token stored → Expo → device) without waiting on a real event.
   */
  async sendTest(userId: string) {
    const tokenCount = await this.prisma.pushToken.count({ where: { userId } });
    await this.sendToUsers([userId], {
      title: 'Test notification 🔔',
      body: 'If you can see this, push notifications are working.',
      data: { type: 'TEST' },
    });
    return { ok: tokenCount > 0, tokenCount };
  }

  /**
   * Send a push to every registered device of the given users. Best-effort:
   * failures are logged, and tokens Expo reports as unregistered are pruned.
   */
  async sendToUsers(
    userIds: string[],
    payload: { title: string; body: string; data?: Record<string, unknown> },
  ) {
    if (userIds.length === 0) return;

    const rows = await this.prisma.pushToken.findMany({
      where: { userId: { in: userIds } },
      select: { token: true },
    });
    const tokens = rows
      .map((r) => r.token)
      .filter((t) => Expo.isExpoPushToken(t));
    if (tokens.length === 0) return;

    const messages: ExpoPushMessage[] = tokens.map((to) => ({
      to,
      sound: 'default',
      title: payload.title,
      body: payload.body,
      data: payload.data ?? {},
    }));

    const invalidTokens: string[] = [];
    for (const chunk of this.expo.chunkPushNotifications(messages)) {
      try {
        const receipts = await this.expo.sendPushNotificationsAsync(chunk);
        receipts.forEach((receipt, i) => {
          if (
            receipt.status === 'error' &&
            receipt.details?.error === 'DeviceNotRegistered'
          ) {
            invalidTokens.push(chunk[i].to as string);
          }
        });
      } catch (err) {
        this.logger.warn(`Expo push send failed: ${String(err)}`);
      }
    }

    if (invalidTokens.length > 0) {
      await this.prisma.pushToken.deleteMany({
        where: { token: { in: invalidTokens } },
      });
    }
  }
}
