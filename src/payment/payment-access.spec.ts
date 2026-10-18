import { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { PaymentController } from 'src/payment/payment.controller';
import { AdminController } from 'src/admin/admin.controller';
import { AdminGuard } from 'src/guards/admin.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));
jest.mock('src/invoice/invoice.service', () => ({ InvoiceService: class {} }));

describe('payment audit authorization', () => {
  // Reflection must receive the original handler, preserving its decorators.
  const resolutionHandler = Reflect.get(
    PaymentController.prototype,
    'resolvePendingPayment',
  ) as () => unknown;
  it.each(['getSubscribers', 'getSubscriberDetail', 'getStats'] as const)(
    'protects administrator %s financial reads',
    (method) => {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        Reflect.get(AdminController.prototype, method),
      ) as unknown[];
      expect(guards).toContain(AdminGuard);
    },
  );

  it('requires both administrator role and allowed position for payment resolution', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      resolutionHandler,
    ) as unknown[];
    expect(guards).toContain(AdminGuard);
    expect(guards).toContain(PositionGuard);
  });

  function context(user: { role: string; adminPosition?: string }) {
    return {
      getClass: () => PaymentController,
      getHandler: () => resolutionHandler,
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    } as unknown as ExecutionContext;
  }

  it('rejects ordinary authenticated users and moderators', () => {
    expect(() =>
      new AdminGuard().canActivate(context({ role: 'USER' })),
    ).toThrow('Admin access');
    expect(() =>
      new PositionGuard(new Reflector()).canActivate(
        context({ role: 'ADMIN', adminPosition: 'MODERATOR' }),
      ),
    ).toThrow('permission');
  });

  it.each(['ADMIN', 'SUPER_ADMIN'])(
    'permits the %s position to resolve payments',
    (adminPosition) => {
      const requestContext = context({ role: 'ADMIN', adminPosition });
      expect(new AdminGuard().canActivate(requestContext)).toBe(true);
      expect(
        new PositionGuard(new Reflector()).canActivate(requestContext),
      ).toBe(true);
    },
  );
});
