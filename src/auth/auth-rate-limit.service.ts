import { Injectable } from '@nestjs/common';
import { isWindowTick } from 'src/utils/background-window';
import { Cron } from '@nestjs/schedule';
import { createHash } from 'node:crypto';
import { PrismaService } from 'src/prisma/prisma.service';

@Injectable()
export class AuthRateLimitService {
  constructor(private readonly prisma: PrismaService) {}

  async consume(
    scope: string,
    identity: string,
    limit: number,
    windowSeconds: number,
  ) {
    // Store no raw email/IP. One atomic statement shares the budget across
    // workers and prevents concurrent requests from racing a read/update pair.
    const key = createHash('sha256')
      .update(`${scope}:${identity}`)
      .digest('hex');
    const [bucket] = await this.prisma.$queryRaw<
      { count: number; retryAfter: number }[]
    >`
      INSERT INTO "AuthRateLimit" ("key", "count", "expiresAt")
      VALUES (${key}, 1, CURRENT_TIMESTAMP + ${windowSeconds} * INTERVAL '1 second')
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN "AuthRateLimit"."expiresAt" <= CURRENT_TIMESTAMP
          THEN 1 ELSE LEAST("AuthRateLimit"."count" + 1, ${limit + 1}) END,
        "expiresAt" = CASE WHEN "AuthRateLimit"."expiresAt" <= CURRENT_TIMESTAMP
          THEN CURRENT_TIMESTAMP + ${windowSeconds} * INTERVAL '1 second'
          ELSE "AuthRateLimit"."expiresAt" END
      RETURNING "count", GREATEST(1, CEIL(EXTRACT(EPOCH FROM
        ("expiresAt" - CURRENT_TIMESTAMP))))::integer AS "retryAfter"
    `;
    return { allowed: bucket.count <= limit, retryAfter: bucket.retryAfter };
  }

  // Fires every minute but works every 15 (or on the window clock, see utils/background-window.ts).
  @Cron('0 * * * * *')
  async removeExpiredBuckets() {
    if (!isWindowTick(new Date(), undefined, 15)) return;
    await this.prisma.$executeRaw`
      DELETE FROM "AuthRateLimit" WHERE "expiresAt" < CURRENT_TIMESTAMP - INTERVAL '1 hour'
    `;
  }
}
