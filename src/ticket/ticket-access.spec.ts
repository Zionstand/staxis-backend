import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { TicketController } from './ticket.controller';
import { AdminGuard } from 'src/guards/admin.guard';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));

// Exercise the authorization registered on each route. Removing a route guard
// must fail even if the AdminGuard implementation still passes its own tests.
describe('ticket administrative authorization', () => {
  const methods = [
    'getAdminStats',
    'getAdminTickets',
    'getAdminTicketDetail',
    'adminReply',
    'updateStatus',
  ] as const;

  function authorize(
    method: (typeof methods)[number],
    user?: { role: string },
  ) {
    const handler = Reflect.get(
      TicketController.prototype,
      method,
    ) as () => unknown;
    const guards =
      (Reflect.getMetadata(GUARDS_METADATA, handler) as
        unknown[] | undefined) ?? [];
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => TicketController,
    } as unknown as ExecutionContext;
    for (const guard of guards) {
      if (guard === AdminGuard) new AdminGuard().canActivate(context);
    }
    return true;
  }

  it.each(methods)('%s rejects an ordinary authenticated client', (method) => {
    expect(() => authorize(method, { role: 'CLIENT' })).toThrow(
      ForbiddenException,
    );
  });

  it.each(methods)('%s rejects a missing identity', (method) => {
    expect(() => authorize(method)).toThrow(ForbiddenException);
  });

  it.each(methods)('%s permits authenticated administrators', (method) => {
    expect(authorize(method, { role: 'ADMIN' })).toBe(true);
  });

  it('keeps subscriber ticket routes available to ordinary clients', () => {
    for (const method of [
      'createTicket',
      'getMyTickets',
      'getMyTicketDetail',
      'replyToTicket',
      'getOpenCount',
    ] as const) {
      const guards =
        (Reflect.getMetadata(
          GUARDS_METADATA,
          Reflect.get(TicketController.prototype, method),
        ) as unknown[] | undefined) ?? [];
      expect(guards).not.toContain(AdminGuard);
    }
  });
});
