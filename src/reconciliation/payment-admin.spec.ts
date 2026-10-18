import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { PrismaService } from 'src/prisma/prisma.service';
import { PaymentService } from 'src/payment/payment.service';
import { AdminGuard } from 'src/guards/admin.guard';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { PaymentAdminController } from './payment-admin.controller';
import { PaymentAdminService } from './payment-admin.service';
import type { PaymentReconciler } from './payment-reconciler';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/payment/payment.service', () => ({ PaymentService: class {} }));

describe('global administrator payment ledger', () => {
  it('requires authenticated administrator role and allowed position', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, PaymentAdminController),
    ).toEqual(
      expect.arrayContaining([JwtAuthGuard, AdminGuard, PositionGuard]),
    );
    const context = (user: unknown) =>
      ({
        getClass: () => PaymentAdminController,
        getHandler: () => PaymentAdminController,
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
      }) as unknown as ExecutionContext;
    expect(() =>
      new AdminGuard().canActivate(context({ role: 'CLIENT' })),
    ).toThrow(ForbiddenException);
    expect(() =>
      new PositionGuard(new Reflector()).canActivate(
        context({ role: 'ADMIN', adminPosition: 'MODERATOR' }),
      ),
    ).toThrow();
    expect(
      new PositionGuard(new Reflector()).canActivate(
        context({ role: 'ADMIN', adminPosition: 'SUPER_ADMIN' }),
      ),
    ).toBe(true);
  });

  it('returns only the admin projection, never checkout URLs or provider tokens', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: 'tx1',
          reference: 'ref1',
          amount: 100,
          currency: 'NGN',
          description: 'Plan',
          status: 'Paid',
          requiresReview: false,
          date: new Date(),
          source: 'subscription',
          companyId: 'c1',
          companyName: 'Company',
          contactName: 'Payer',
          contactEmail: 'payer@example.test',
          contactPhone: null,
          authorizationUrl: 'secret-checkout',
          email_token: 'provider-secret',
        },
      ])
      .mockResolvedValueOnce([{ total: 1n }]);
    const service = new PaymentAdminService(
      { $queryRaw: query } as unknown as PrismaService,
      {} as PaymentService,
      {} as PaymentReconciler,
    );
    const result = await service.list({
      page: 1,
      limit: 25,
      status: 'Paid',
      search: 'payer',
    });
    expect(result.total).toBe(1);
    expect(result.payments[0].contact?.email).toBe('payer@example.test');
    expect(JSON.stringify(result)).not.toMatch(
      /secret-checkout|provider-secret|authorizationUrl|email_token/,
    );
  });

  it('keeps administrative rechecks audited and never manually marks a charge paid', async () => {
    const audit = {
      create: jest.fn().mockResolvedValue({ id: 'a1' }),
      update: jest.fn(),
    };
    const reconcile = jest
      .fn()
      .mockRejectedValue(new Error('provider unavailable'));
    const service = new PaymentAdminService(
      { paymentReviewAction: audit } as unknown as PrismaService,
      {} as PaymentService,
      { reconcile } as unknown as PaymentReconciler,
    );
    await expect(service.recheck('admin1', 'ref1')).rejects.toThrow();
    expect(audit.create).toHaveBeenCalledWith({
      data: {
        reference: 'ref1',
        actorId: 'admin1',
        action: 'RECHECK',
        result: 'REQUESTED',
      },
    });
    expect(audit.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { result: 'RECONCILIATION_RETRY' },
    });
  });
});
