import { createHmac } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { PaystackWebhookService } from './paystack-webhook.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

describe('durable Paystack webhook ingestion', () => {
  const inbox = {
    upsert: jest.fn(),
    findMany: jest.fn(),
    updateMany: jest.fn(),
  };
  const dispatcher = {
    reconcile: jest.fn(),
    processSubscriptionEvent: jest.fn(),
  };
  let service: PaystackWebhookService;
  const raw = Buffer.from(
    '{ "event": "charge.success", "data": { "reference": "bound-ref" } }',
  );
  const signature = (body: Buffer) =>
    createHmac('sha512', 'test-secret').update(body).digest('hex');
  beforeEach(() => {
    jest.resetAllMocks();
    process.env.PAYSTACK_SECRET_KEY = 'test-secret';
    inbox.upsert.mockResolvedValue({ id: 'e1' });
    inbox.updateMany.mockResolvedValue({ count: 1 });
    service = new PaystackWebhookService(
      { paystackWebhookInbox: inbox } as unknown as PrismaService,
      dispatcher,
    );
  });
  it('authenticates exact raw bytes and commits a minimal inbox row before acknowledgment', async () => {
    await expect(service.accept(raw, signature(raw))).resolves.toEqual({
      received: true,
    });
    expect(inbox.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: {},
        create: expect.objectContaining({
          eventType: 'charge.success',
          reference: 'bound-ref',
          routing: { eventType: 'charge.success', reference: 'bound-ref' },
        }) as unknown,
      }),
    );
    expect(dispatcher.reconcile).not.toHaveBeenCalled();
    expect(JSON.stringify(inbox.upsert.mock.calls)).not.toContain(
      'test-secret',
    );
  });
  it.each([undefined, '', 'x'.repeat(128), 'a'.repeat(127)])(
    'rejects malformed signatures without storage',
    async (header) => {
      await expect(service.accept(raw, header)).rejects.toThrow();
      expect(inbox.upsert).not.toHaveBeenCalled();
    },
  );
  it('rejects a valid signature for differently serialized JSON', async () => {
    const rewritten = Buffer.from(
      JSON.stringify(JSON.parse(raw.toString()) as unknown),
    );
    await expect(service.accept(raw, signature(rewritten))).rejects.toThrow();
    expect(inbox.upsert).not.toHaveBeenCalled();
  });
  it('fails delivery when durable acceptance fails so the provider can retry', async () => {
    inbox.upsert.mockRejectedValue(new Error('database unavailable'));
    await expect(service.accept(raw, signature(raw))).rejects.toThrow();
  });
  it('ignores unsupported authenticated events without inventing a payment', async () => {
    const other = Buffer.from(
      '{"event":"customeridentification.success","data":{}}',
    );
    await expect(service.accept(other, signature(other))).resolves.toEqual({
      received: true,
      ignored: true,
    });
    expect(inbox.upsert).not.toHaveBeenCalled();
  });
  it('allows only the winner of the atomic worker lease to settle', async () => {
    inbox.findMany.mockResolvedValue([
      {
        id: 'e1',
        reference: 'bound-ref',
        eventType: 'charge.success',
        routing: { eventType: 'charge.success', reference: 'bound-ref' },
        attempts: 0,
      },
    ]);
    inbox.updateMany.mockResolvedValue({ count: 0 });
    await service.processBatch();
    expect(dispatcher.reconcile).not.toHaveBeenCalled();
  });
  it('retains a provider failure for a later retry and clears its lease', async () => {
    inbox.findMany.mockResolvedValue([
      {
        id: 'e1',
        reference: 'bound-ref',
        eventType: 'charge.success',
        routing: { eventType: 'charge.success', reference: 'bound-ref' },
        attempts: 0,
      },
    ]);
    dispatcher.reconcile.mockRejectedValue(
      new Error('temporary provider failure'),
    );
    await service.processBatch();
    expect(inbox.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: 'RETRY',
          leaseToken: null,
          leaseUntil: null,
        }) as unknown,
      }),
    );
  });

  it('stores only the explicit signed invoice association without customer/card payloads', async () => {
    const invoice = Buffer.from(
      JSON.stringify({
        event: 'invoice.update',
        data: {
          paid: true,
          invoice_code: 'INV_known',
          period_start: '2026-10-01T00:00:00Z',
          period_end: '2026-11-01T00:00:00Z',
          transaction: { reference: 'renewal', status: 'success' },
          subscription: {
            subscription_code: 'SUB_known',
            email_token: 'secret-token',
          },
          customer: {
            customer_code: 'CUS_known',
            email: 'private@example.test',
          },
          authorization: { last4: '1234', authorization_code: 'secret-card' },
        },
      }),
    );
    await service.accept(invoice, signature(invoice));
    expect(inbox.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          reference: 'renewal',
          routing: {
            eventType: 'invoice.update',
            reference: 'renewal',
            subscriptionCode: 'SUB_known',
            customerCode: 'CUS_known',
            invoiceCode: 'INV_known',
            periodStart: '2026-10-01T00:00:00Z',
            periodEnd: '2026-11-01T00:00:00Z',
          },
        }) as unknown,
      }),
    );
    expect(JSON.stringify(inbox.upsert.mock.calls)).not.toMatch(
      /secret-token|private@example|1234|secret-card/,
    );
  });

  it('keeps unsupported successful invoice shapes visible for review', async () => {
    const invoice = Buffer.from(
      '{"event":"invoice.update","data":{"paid":true,"invoice_code":"INV_unknown"}}',
    );
    await service.accept(invoice, signature(invoice));
    expect(inbox.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          state: 'REVIEW',
          errorCode: 'UNSUPPORTED_EVENT_SHAPE',
        }) as unknown,
      }),
    );
    expect(dispatcher.processSubscriptionEvent).not.toHaveBeenCalled();
  });

  it('does not treat a failed invoice update as a successful charge', async () => {
    const invoice = Buffer.from(
      '{"event":"invoice.update","data":{"paid":false,"transaction":{"status":"failed","reference":"failed"}}}',
    );
    await expect(service.accept(invoice, signature(invoice))).resolves.toEqual({
      received: true,
      ignored: true,
    });
    expect(inbox.upsert).not.toHaveBeenCalled();
  });

  it('stops retrying mismatches and preserves the reference for operator review', async () => {
    inbox.findMany.mockResolvedValue([
      {
        id: 'e1',
        reference: 'ref',
        eventType: 'charge.success',
        routing: {},
        attempts: 0,
      },
    ]);
    dispatcher.reconcile.mockRejectedValue(
      new BadRequestException({
        code: 'PAYMENT_MISMATCH',
        message: 'Mismatch',
      }),
    );
    await service.processBatch();
    expect(inbox.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'e1',
          leaseToken: expect.any(String) as unknown,
        }) as unknown,
        data: expect.objectContaining({
          state: 'REVIEW',
          errorCode: 'PAYMENT_MISMATCH',
          leaseToken: null,
        }) as unknown,
      }),
    );
  });

  it.each(['PAYMENT_NOT_SUCCESSFUL', 'PAYMENT_NOT_FOUND'])(
    'expires unpaid recovery polling for %s without requiring payment review',
    async (code) => {
      inbox.findMany.mockResolvedValue([
        {
          id: 'e1',
          reference: 'ref',
          eventType: 'checkout.reconcile',
          routing: {},
          attempts: 29,
        },
      ]);
      dispatcher.reconcile.mockRejectedValue(
        new BadRequestException({
          code,
          paymentStatus: 'abandoned',
        }),
      );
      await service.processBatch();
      expect(inbox.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: 'EXPIRED',
            errorCode: code,
          }) as unknown,
        }),
      );
    },
  );

  it('keeps an authenticated success event in review when its charge is still missing', async () => {
    inbox.findMany.mockResolvedValue([
      {
        id: 'e1',
        reference: 'ref',
        eventType: 'charge.success',
        routing: {},
        attempts: 11,
      },
    ]);
    dispatcher.reconcile.mockRejectedValue(
      new BadRequestException({ code: 'PAYMENT_NOT_FOUND' }),
    );
    await service.processBatch();
    expect(inbox.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: 'REVIEW',
          errorCode: 'PAYMENT_NOT_FOUND',
        }) as unknown,
      }),
    );
  });
});
