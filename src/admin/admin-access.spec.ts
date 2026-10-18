import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AdminController } from './admin.controller';
import { AdminGuard } from 'src/guards/admin.guard';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));

describe('admin read authorization', () => {
  const methods = [
    'getSubscribers',
    'getSubscriberDetail',
    'getStats',
    'getAdminTeam',
    'getCompanyManagers',
  ] as const;

  function authorize(
    method: (typeof methods)[number],
    user?: { role: string },
  ) {
    const handler = Reflect.get(
      AdminController.prototype,
      method,
    ) as () => unknown;
    const guards =
      (Reflect.getMetadata(GUARDS_METADATA, handler) as
        unknown[] | undefined) ?? [];
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => AdminController,
    } as unknown as ExecutionContext;

    for (const guard of guards) {
      if (guard === AdminGuard) new AdminGuard().canActivate(context);
    }
    return true;
  }

  it('keeps the controller behind JWT authentication', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminController)).toContain(
      JwtAuthGuard,
    );
  });

  it.each(methods)('%s is wired to the administrator role guard', (method) => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      Reflect.get(AdminController.prototype, method),
    ) as unknown[];
    expect(guards).toContain(AdminGuard);
  });

  it.each(methods)('%s rejects ordinary authenticated users', (method) => {
    expect(() => authorize(method, { role: 'CLIENT' })).toThrow(
      ForbiddenException,
    );
  });

  it.each(methods)('%s permits administrators', (method) => {
    expect(authorize(method, { role: 'ADMIN' })).toBe(true);
  });
});
