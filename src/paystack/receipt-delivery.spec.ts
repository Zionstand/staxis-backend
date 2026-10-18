import { processReceiptDeliveries } from './receipt-delivery';
import type { PrismaService } from 'src/prisma/prisma.service';

describe('receipt delivery leases', () => {
  const jobs = { findMany: jest.fn(), updateMany: jest.fn() };
  const prisma = { paymentReceiptDelivery: jobs } as unknown as PrismaService;
  const deliver = jest.fn();
  beforeEach(() => {
    jest.resetAllMocks();
    jobs.findMany.mockResolvedValue([
      {
        id: 'job1',
        reference: 'ref1',
        kind: 'subscription',
        attempts: 0,
        payload: {},
      },
    ]);
    jobs.updateMany.mockResolvedValue({ count: 1 });
  });
  it('does not send when another replica owns the claim', async () => {
    jobs.updateMany.mockResolvedValue({ count: 0 });
    await processReceiptDeliveries(prisma, ['subscription'], deliver);
    expect(deliver).not.toHaveBeenCalled();
  });
  it('marks delivery complete only with its own lease token', async () => {
    await processReceiptDeliveries(prisma, ['subscription'], deliver);
    expect(deliver).toHaveBeenCalledTimes(1);
    const calls = jobs.updateMany.mock.calls as unknown[][];
    const claim = calls[0][0] as {
      data: { leaseToken: string };
    };
    expect(jobs.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'job1', leaseToken: claim.data.leaseToken },
        data: expect.objectContaining({ state: 'SENT' }) as unknown,
      }),
    );
  });
  it('leaves failed delivery retryable without touching financial records', async () => {
    deliver.mockRejectedValue(new Error('mail unavailable'));
    await processReceiptDeliveries(prisma, ['subscription'], deliver);
    expect(jobs.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: 'RETRY',
          errorCode: 'RECEIPT_DELIVERY_FAILED',
          leaseToken: null,
        }) as unknown,
      }),
    );
  });
  it('exposes repeated delivery failure for operator review', async () => {
    jobs.findMany.mockResolvedValue([
      {
        id: 'job1',
        reference: 'ref1',
        kind: 'subscription',
        attempts: 9,
        payload: {},
      },
    ]);
    deliver.mockRejectedValue(new Error('mail unavailable'));
    await processReceiptDeliveries(prisma, ['subscription'], deliver);
    expect(jobs.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ state: 'FAILED' }) as unknown,
      }),
    );
  });
});
