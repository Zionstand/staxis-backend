import { BadRequestException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { PaymentService } from 'src/payment/payment.service';
import { OndemandService } from 'src/ondemand/ondemand.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentReconciliationScheduler } from './payment-reconciliation.scheduler';
import { PaystackWebhookService } from './paystack-webhook.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/payment/payment.service', () => ({ PaymentService: class {} }));
jest.mock('src/ondemand/ondemand.service', () => ({
  OndemandService: class {},
}));

describe('shared payment recovery dispatch', () => {
  const attempt = { findUnique: jest.fn() };
  const transaction = { findUnique: jest.fn() };
  const inbox = {
    findFirst: jest.fn(),
    updateMany: jest.fn(),
    upsert: jest.fn(),
  };
  const query = jest.fn();
  const payment = {
    reconcileReference: jest.fn(),
    reconcileSubscriptionEvent: jest.fn(),
  };
  const ondemand = { reconcilePayment: jest.fn() };
  let service: PaymentReconciliationService;
  beforeEach(() => {
    jest.resetAllMocks();
    service = new PaymentReconciliationService(
      {
        paymentAttempt: attempt,
        transaction,
        paystackWebhookInbox: inbox,
        $queryRaw: query,
      } as unknown as PrismaService,
      payment as unknown as PaymentService,
      ondemand as unknown as OndemandService,
    );
  });

  it('uses the stored on-demand attempt before looking at subscription events', async () => {
    attempt.findUnique.mockResolvedValue({ id: 'attempt' });
    await service.reconcile('order-ref');
    expect(ondemand.reconcilePayment).toHaveBeenCalledWith('order-ref');
    expect(inbox.findFirst).not.toHaveBeenCalled();
    expect(payment.reconcileReference).not.toHaveBeenCalled();
  });

  it('replays recurring charges only with a stored authenticated invoice association', async () => {
    const event = {
      eventType: 'invoice.update',
      reference: 'renew-ref',
      subscriptionCode: 'SUB_bound',
    };
    inbox.findFirst.mockResolvedValue({ routing: event });
    await service.reconcile('renew-ref');
    expect(payment.reconcileSubscriptionEvent).toHaveBeenCalledWith(event);
    expect(payment.reconcileReference).not.toHaveBeenCalled();
    expect(inbox.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          reference: 'renew-ref',
          state: 'REVIEW',
          errorCode: 'PAYMENT_UNBOUND',
        },
      }),
    );
  });

  it('uses a saved subscription checkout when no invoice association exists', async () => {
    transaction.findUnique.mockResolvedValue({ id: 'saved' });
    await service.reconcile('checkout-ref');
    expect(payment.reconcileReference).toHaveBeenCalledWith('checkout-ref');
    expect(payment.reconcileSubscriptionEvent).not.toHaveBeenCalled();
  });

  it('never verifies an arbitrary unbound reference', async () => {
    await expect(service.reconcile('unbound')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(payment.reconcileReference).not.toHaveBeenCalled();
    expect(ondemand.reconcilePayment).not.toHaveBeenCalled();
  });

  it('keeps earlier unbound review records unresolved when invoice settlement fails', async () => {
    payment.reconcileSubscriptionEvent.mockRejectedValue(
      new Error('provider unavailable'),
    );
    await expect(
      service.processSubscriptionEvent({
        eventType: 'invoice.update',
        reference: 'ref',
      }),
    ).rejects.toThrow();
    expect(inbox.updateMany).not.toHaveBeenCalled();
  });

  it('queues stable deduplicated recovery jobs without charging the provider', async () => {
    query.mockResolvedValue([{ reference: 'saved-ref' }]);
    await service.queuePendingChecks();
    expect(inbox.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventKey: 'checkout:saved-ref' },
        update: {},
        create: expect.objectContaining({
          eventType: 'checkout.reconcile',
          reference: 'saved-ref',
        }) as unknown,
      }),
    );
    expect(payment.reconcileReference).not.toHaveBeenCalled();
    expect(ondemand.reconcilePayment).not.toHaveBeenCalled();
    const call = query.mock.calls[0] as unknown[];
    const sql = (call[0] as { sql: string }).sql;
    expect(sql).toContain(
      `t."status" IN ('Pending','Hidden','Resolved','Failed','Replaced')`,
    );
    expect(sql).toContain(
      `a."status" IN ('Pending','Failed','Resolved','Replaced')`,
    );
  });
});

describe('payment recovery scheduler', () => {
  it('prevents overlapping local batches while isolating a failed queue from other durable jobs', async () => {
    let release: (() => void) | undefined;
    const queuePendingChecks = jest
      .fn()
      .mockResolvedValue(undefined)
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
    const processBatch = jest
      .fn()
      .mockRejectedValue(new Error('temporary provider failure'));
    const payment = {
      retryRenewalCancellations: jest.fn(),
      retryReceiptDeliveries: jest.fn(),
    };
    const ondemand = { retryReceiptDeliveries: jest.fn() };
    const scheduler = new PaymentReconciliationScheduler(
      { processBatch } as unknown as PaystackWebhookService,
      payment as unknown as PaymentService,
      ondemand as unknown as OndemandService,
      { queuePendingChecks } as unknown as PaymentReconciliationService,
    );
    const running = scheduler.run();
    await scheduler.run();
    expect(queuePendingChecks).toHaveBeenCalledTimes(1);
    release?.();
    await running;
    expect(payment.retryRenewalCancellations).toHaveBeenCalledTimes(1);
    expect(payment.retryReceiptDeliveries).toHaveBeenCalledTimes(1);
    expect(ondemand.retryReceiptDeliveries).toHaveBeenCalledTimes(1);
    await scheduler.run();
    // The next batch starts after the first finishes.
    expect(queuePendingChecks).toHaveBeenCalledTimes(2);
  });
});
