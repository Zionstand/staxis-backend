import { ExecutionContext, HttpException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AuthController } from './auth.controller';
import { AuthRateLimitService } from './auth-rate-limit.service';
import { AuthRateLimitGuard } from './guards/auth-rate-limit.guard';
import { LocalAuthGuard } from './guards/local-auth.guard';
import type { AuthService } from './auth.service';
import type { EmailVerificationService } from './email-verification.service';
import type { PrismaService } from 'src/prisma/prisma.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));

describe('authentication abuse controls', () => {
  function setup(
    route = 'login',
    body: unknown = { email: ' User@Example.COM ' },
  ) {
    const consume = jest
      .fn()
      .mockResolvedValue({ allowed: true, retryAfter: 42 });
    const setHeader = jest.fn();
    const request = {
      ip: '192.0.2.1',
      body,
      headers: { 'x-forwarded-for': 'attacker', 'x-app-secret': 'old-secret' },
    };
    const context = {
      getHandler: () => ({ name: route }),
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({ setHeader }),
      }),
    } as unknown as ExecutionContext;
    const guard = new AuthRateLimitGuard({
      consume,
    } as unknown as AuthRateLimitService);
    return { consume, setHeader, request, context, guard };
  }

  it('runs controller throttling before the password guard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AuthController)).toContain(
      AuthRateLimitGuard,
    );
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        Reflect.get(AuthController.prototype, 'login') as object,
      ),
    ).toContain(LocalAuthGuard);
  });

  it('normalizes account limits and ignores forged proxy/mobile headers', async () => {
    const t = setup();
    expect(await t.guard.canActivate(t.context)).toBe(true);
    expect(t.consume.mock.calls).toEqual([
      ['auth:ip', '192.0.2.1', 150, 900],
      ['auth:login:ip', '192.0.2.1', 30, 900],
      ['auth:login:account', 'user@example.com', 10, 900],
    ]);
  });

  it.each([0, 1, 2])(
    'rejects an exhausted budget at level %s with Retry-After',
    async (level) => {
      const t = setup();
      t.consume.mockReset();
      for (let i = 0; i < level; i++)
        t.consume.mockResolvedValueOnce({ allowed: true });
      t.consume.mockResolvedValue({ allowed: false, retryAfter: 42 });
      await expect(t.guard.canActivate(t.context)).rejects.toMatchObject({
        status: 429,
      });
      expect(t.setHeader).toHaveBeenCalledWith('Retry-After', '42');
      expect(t.consume).toHaveBeenCalledTimes(level + 1);
    },
  );

  it.each([
    'registerUser',
    'forgotPassword',
    'verifyCode',
    'setNewPassword',
    'refresh',
    'googleExchange',
    'googleIdToken',
  ])('limits %s', async (route) => {
    const t = setup(route);
    await t.guard.canActivate(t.context);
    expect(t.consume).toHaveBeenCalledWith(
      `auth:${route}:ip`,
      '192.0.2.1',
      expect.any(Number),
      900,
    );
  });

  it('allows logout and fails closed on a database error', async () => {
    const logout = setup('logout');
    expect(await logout.guard.canActivate(logout.context)).toBe(true);
    expect(logout.consume).not.toHaveBeenCalled();
    const login = setup();
    login.consume.mockRejectedValue(new Error('database unavailable'));
    await expect(login.guard.canActivate(login.context)).rejects.toThrow(
      'database unavailable',
    );
  });

  it('still IP-limits invalid email bodies', async () => {
    const t = setup('login', { email: { unexpected: 'object' } });
    await t.guard.canActivate(t.context);
    expect(t.consume).toHaveBeenCalledTimes(2);
  });

  it('allows native recovery without a secret, and verifies supplied web proofs', async () => {
    const service = {
      verifyTurnstile: jest.fn(),
      sendPasswordResetOTP: jest.fn().mockResolvedValue({ message: 'sent' }),
    };
    const controller = new AuthController(
      service as unknown as AuthService,
      {} as unknown as EmailVerificationService,
    );
    await controller.forgotPassword({ email: 'u@example.com' });
    expect(service.verifyTurnstile).not.toHaveBeenCalled();
    await controller.forgotPassword({
      email: 'u@example.com',
      turnstileToken: 'proof',
    });
    expect(service.verifyTurnstile).toHaveBeenCalledWith('proof');
    service.verifyTurnstile.mockRejectedValue(
      new HttpException('Invalid proof', 400),
    );
    await expect(
      controller.forgotPassword({
        email: 'u@example.com',
        turnstileToken: 'bad',
      }),
    ).rejects.toThrow('Invalid proof');
    expect(service.sendPasswordResetOTP).toHaveBeenCalledTimes(2);
  });
});

describe('persistent rate-limit counter', () => {
  it('parameterizes a hashed identity and enforces returned atomic count', async () => {
    const $queryRaw = jest
      .fn()
      .mockResolvedValue([{ count: 10, retryAfter: 123 }]);
    const service = new AuthRateLimitService({
      $queryRaw,
    } as unknown as PrismaService);
    expect(
      await service.consume('login', 'private@example.com', 10, 900),
    ).toEqual({ allowed: true, retryAfter: 123 });
    const [sql, key] = $queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      string,
    ];
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(sql.join('?')).toContain('ON CONFLICT');
    expect(JSON.stringify($queryRaw.mock.calls)).not.toContain(
      'private@example.com',
    );
    $queryRaw.mockResolvedValue([{ count: 11, retryAfter: 120 }]);
    expect(
      await service.consume('login', 'private@example.com', 10, 900),
    ).toEqual({ allowed: false, retryAfter: 120 });
  });
});
