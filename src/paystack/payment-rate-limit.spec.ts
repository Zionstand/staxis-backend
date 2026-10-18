import { ExecutionContext } from '@nestjs/common';
import { AuthRateLimitService } from 'src/auth/auth-rate-limit.service';
import { PaymentRateLimitGuard } from './payment-rate-limit.guard';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

describe('shared payment request budgets', () => {
  function setup(allowed: boolean) {
    const consume = jest.fn().mockResolvedValue({ allowed, retryAfter: 42 });
    const setHeader = jest.fn();
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          path: '/payment/initialize',
          ip: '127.0.0.1',
          user: { id: 'u1' },
          params: {},
        }),
        getResponse: () => ({ setHeader }),
      }),
    } as unknown as ExecutionContext;
    return {
      guard: new PaymentRateLimitGuard({
        consume,
      } as unknown as AuthRateLimitService),
      consume,
      setHeader,
      context,
    };
  }
  it('shares separate IP and authenticated identity initialization budgets', async () => {
    const { guard, consume, context } = setup(true);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(consume.mock.calls).toEqual([
      ['payment-ip:initialize', '127.0.0.1', 500, 600],
      ['payment-identity:initialize', 'u1', 10, 600],
    ]);
  });
  it('returns retry timing and rejects when a budget is exhausted', async () => {
    const { guard, setHeader, context } = setup(false);
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 429,
    });
    expect(setHeader).toHaveBeenCalledWith('Retry-After', 42);
  });
});
