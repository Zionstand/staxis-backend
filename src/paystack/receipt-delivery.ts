import { randomUUID } from 'node:crypto';
import type { PaymentReceiptDelivery } from 'generated/prisma/client';
import type { PrismaService } from 'src/prisma/prisma.service';

/** At-least-once mail delivery; financial writes never run from this queue. */
export async function processReceiptDeliveries(
  prisma: PrismaService,
  kinds: string[],
  deliver: (job: PaymentReceiptDelivery) => Promise<void>,
): Promise<void> {
  const due = await prisma.paymentReceiptDelivery.findMany({
    where: {
      kind: { in: kinds },
      state: { in: ['PENDING', 'RETRY', 'PROCESSING'] },
      nextAttemptAt: { lte: new Date() },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    orderBy: { createdAt: 'asc' },
    take: 5,
  });
  for (const job of due) {
    const leaseToken = randomUUID();
    const now = new Date();
    const claimed = await prisma.paymentReceiptDelivery.updateMany({
      where: {
        id: job.id,
        state: { in: ['PENDING', 'RETRY', 'PROCESSING'] },
        nextAttemptAt: { lte: now },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
      },
      data: {
        state: 'PROCESSING',
        leaseToken,
        leaseUntil: new Date(now.getTime() + 120_000),
        attempts: { increment: 1 },
      },
    });
    if (claimed.count !== 1) continue;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        deliver(job),
        new Promise<never>((_resolve, reject) => {
          deadline = setTimeout(
            () => reject(new Error('Receipt delivery deadline exceeded')),
            60_000,
          );
        }),
      ]);
      await prisma.paymentReceiptDelivery.updateMany({
        where: { id: job.id, leaseToken },
        data: {
          state: 'SENT',
          completedAt: new Date(),
          leaseUntil: null,
          leaseToken: null,
          errorCode: null,
        },
      });
    } catch {
      const attempts = job.attempts + 1;
      await prisma.paymentReceiptDelivery.updateMany({
        where: { id: job.id, leaseToken },
        data: {
          state: attempts >= 10 ? 'FAILED' : 'RETRY',
          nextAttemptAt: new Date(
            Date.now() +
              Math.min(3_600_000, 60_000 * 2 ** Math.min(attempts, 6)),
          ),
          errorCode: 'RECEIPT_DELIVERY_FAILED',
          leaseToken: null,
          leaseUntil: null,
        },
      });
    } finally {
      if (deadline) clearTimeout(deadline);
    }
  }
}
