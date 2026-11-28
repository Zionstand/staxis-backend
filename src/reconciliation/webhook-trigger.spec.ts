jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/payment/payment.service', () => ({ PaymentService: class {} }));
jest.mock('src/ondemand/ondemand.service', () => ({
  OndemandService: class {},
}));

import { PaystackWebhookController } from './paystack-webhook.controller';
import { PaymentReconciliationScheduler } from './payment-reconciliation.scheduler';
import type { PaystackWebhookService } from './paystack-webhook.service';

const req = { rawBody: Buffer.from('{}') } as never;
const flush = () => new Promise((r) => setImmediate(r));

describe('a webhook settles payments straight away', () => {
  const build = (accepted: object) => {
    const run = jest.fn().mockResolvedValue(undefined);
    const webhook = {
      accept: jest.fn().mockResolvedValue(accepted),
    } as unknown as PaystackWebhookService;
    const controller = new PaystackWebhookController(webhook, {
      run,
    });
    return { controller, run };
  };

  it('runs recovery after an accepted event, without waiting for the next window', async () => {
    const { controller, run } = build({ received: true });
    expect(await controller.receive(req, 'sig')).toEqual({ received: true });
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not run it for an ignored event', async () => {
    const { controller, run } = build({ received: true, ignored: true });
    await controller.receive(req, 'sig');
    await flush();
    expect(run).not.toHaveBeenCalled();
  });

  it('still answers when recovery fails', async () => {
    const { controller, run } = build({ received: true });
    run.mockRejectedValue(new Error('db down'));
    await expect(controller.receive(req, 'sig')).resolves.toEqual({
      received: true,
    });
    await flush();
  });

  it('answers when there is no scheduler wired in', async () => {
    const webhook = {
      accept: jest.fn().mockResolvedValue({ received: true }),
    } as unknown as PaystackWebhookService;
    const controller = new PaystackWebhookController(webhook);
    await expect(controller.receive(req, 'sig')).resolves.toEqual({
      received: true,
    });
  });
});

describe('the minute cron only works on the window clock', () => {
  const noop = {} as never;
  const make = () => {
    const s = new PaymentReconciliationScheduler(noop, noop, noop, noop);
    const run = jest.spyOn(s, 'run').mockResolvedValue(undefined);
    return { s, run };
  };
  afterEach(() => {
    jest.useRealTimers();
    delete process.env.BACKGROUND_WINDOW_MIN;
  });

  it('skips off-window minutes', async () => {
    jest.useFakeTimers().setSystemTime(Date.UTC(2026, 10, 28, 10, 7, 0));
    const { s, run } = make();
    await s.tick();
    expect(run).not.toHaveBeenCalled();
  });

  it('works on the boundary', async () => {
    jest.useFakeTimers().setSystemTime(Date.UTC(2026, 10, 28, 10, 20, 0));
    const { s, run } = make();
    await s.tick();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('works every minute when the window is off', async () => {
    process.env.BACKGROUND_WINDOW_MIN = '0';
    jest.useFakeTimers().setSystemTime(Date.UTC(2026, 10, 28, 10, 7, 0));
    const { s, run } = make();
    await s.tick();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
