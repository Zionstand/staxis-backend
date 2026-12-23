import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  ValidationPipe,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { AdminGuard } from 'src/guards/admin.guard';
import { IS_PUBLIC_KEY } from 'src/decorators/public.decorator';
import { POSITION_KEY } from 'src/decorators/require-position.decorator';
import { AdminPlansController } from 'src/plans/admin-plans.controller';
import { AdminSeoController } from 'src/seo/admin-seo.controller';
import { AuditController } from 'src/audit/audit.controller';
import { BroadcastController } from 'src/broadcast/broadcast.controller';
import {
  CreatePlanFeatureDto,
  ReorderItemsDto,
  UpdateBundleDto,
  UpdatePlanDto,
  UpdatePlanFeatureDto,
  UpdateTrackDto,
  UpsertPlanFeatureValueDto,
} from 'src/plans/dto/admin-plans.dto';
import { UpsertSeoDto } from 'src/seo/dto/upsert-seo.dto';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));

describe('Admin RBAC & DTO validation enforcement', () => {
  const reflector = new Reflector();
  const adminGuard = new AdminGuard();
  const positionGuard = new PositionGuard(reflector);

  function runGuards(
    controllerClass: new (...args: never[]) => unknown,
    handlerName: string,
    user?: { role: string; adminPosition?: string | null },
  ) {
    const handler = Reflect.get(
      controllerClass.prototype as object,
      handlerName,
    ) as (...args: unknown[]) => unknown;
    const classGuards =
      (Reflect.getMetadata(GUARDS_METADATA, controllerClass) as
        unknown[] | undefined) ?? [];
    const methodGuards =
      (Reflect.getMetadata(GUARDS_METADATA, handler) as
        unknown[] | undefined) ?? [];
    const guards = [...classGuards, ...methodGuards];

    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => controllerClass,
    } as unknown as ExecutionContext;

    for (const guard of guards) {
      if (guard === AdminGuard) adminGuard.canActivate(context);
      if (guard === PositionGuard) positionGuard.canActivate(context);
    }
    return { guards, handler };
  }

  describe('class-level guarded admin controllers', () => {
    it.each([
      ['AdminPlansController', AdminPlansController, 'createTrack'],
      ['AdminSeoController', AdminSeoController, 'upsert'],
      ['BroadcastController', BroadcastController, 'getTracks'],
      ['BroadcastController', BroadcastController, 'getRecipients'],
      ['BroadcastController', BroadcastController, 'getBroadcasts'],
      ['BroadcastController', BroadcastController, 'getBroadcastDetail'],
      ['BroadcastController', BroadcastController, 'sendBroadcast'],
      ['BroadcastController', BroadcastController, 'deleteBroadcast'],
    ] as const)(
      '%s.%s enforces JwtAuthGuard, AdminGuard, PositionGuard, and SUPER_ADMIN/ADMIN',
      (_name, Ctrl, method) => {
        const classGuards = Reflect.getMetadata(
          GUARDS_METADATA,
          Ctrl,
        ) as unknown[];
        expect(classGuards).toEqual(
          expect.arrayContaining([JwtAuthGuard, AdminGuard, PositionGuard]),
        );

        const requiredPositions = Reflect.getMetadata(
          POSITION_KEY,
          Ctrl,
        ) as string[];
        expect(requiredPositions).toEqual(
          expect.arrayContaining(['SUPER_ADMIN', 'ADMIN']),
        );

        expect(() =>
          runGuards(Ctrl, method, { role: 'CLIENT', adminPosition: null }),
        ).toThrow(ForbiddenException);
        expect(() =>
          runGuards(Ctrl, method, {
            role: 'ADMIN',
            adminPosition: 'MODERATOR',
          }),
        ).toThrow(ForbiddenException);
        expect(() =>
          runGuards(Ctrl, method, { role: 'ADMIN', adminPosition: 'ADMIN' }),
        ).not.toThrow();
        expect(() =>
          runGuards(Ctrl, method, {
            role: 'ADMIN',
            adminPosition: 'SUPER_ADMIN',
          }),
        ).not.toThrow();
      },
    );
  });

  describe('AuditController public vs 19 admin routes', () => {
    const publicMethods = ['getPublicQuestions', 'submitAudit'] as const;
    const adminMethods = [
      'getAdminQuestions',
      'createQuestion',
      'bulkImportQuestions',
      'duplicateQuestion',
      'reorderQuestions',
      'updateQuestion',
      'deleteQuestion',
      'createOption',
      'updateOption',
      'deleteOption',
      'getAllThresholds',
      'getThresholds',
      'createThreshold',
      'updateThreshold',
      'deleteThreshold',
      'getSubmissions',
      'exportSubmissions',
      'getSubmissionDetail',
      'updateFollowUp',
    ] as const;

    it.each(publicMethods)('%s remains @Public() without admin guards', (m) => {
      const handler = Reflect.get(AuditController.prototype, m) as (
        ...args: unknown[]
      ) => unknown;
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
      const guards =
        (Reflect.getMetadata(GUARDS_METADATA, handler) as
          unknown[] | undefined) ?? [];
      expect(guards).not.toContain(AdminGuard);
      expect(guards).not.toContain(PositionGuard);
    });

    it.each(adminMethods)(
      '%s enforces JwtAuthGuard, AdminGuard, PositionGuard and rejects CLIENT/MODERATOR',
      (method) => {
        const handler = Reflect.get(AuditController.prototype, method) as (
          ...args: unknown[]
        ) => unknown;
        const guards = Reflect.getMetadata(
          GUARDS_METADATA,
          handler,
        ) as unknown[];
        expect(guards).toEqual(
          expect.arrayContaining([JwtAuthGuard, AdminGuard, PositionGuard]),
        );
        const positions = Reflect.getMetadata(
          POSITION_KEY,
          handler,
        ) as string[];
        expect(positions).toEqual(
          expect.arrayContaining(['SUPER_ADMIN', 'ADMIN']),
        );

        expect(() =>
          runGuards(AuditController, method, { role: 'CLIENT' }),
        ).toThrow(ForbiddenException);
        expect(() =>
          runGuards(AuditController, method, {
            role: 'ADMIN',
            adminPosition: 'MODERATOR',
          }),
        ).toThrow(ForbiddenException);
        expect(() =>
          runGuards(AuditController, method, {
            role: 'ADMIN',
            adminPosition: 'ADMIN',
          }),
        ).not.toThrow();
      },
    );
  });

  describe('ValidationPipe strictness on new DTO classes', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });

    it.each([
      ['UpdateTrackDto', UpdateTrackDto, { title: 'Core', injected: 'evil' }],
      ['UpdatePlanDto', UpdatePlanDto, { name: 'Pro', injected: 'evil' }],
      [
        'UpdateBundleDto',
        UpdateBundleDto,
        { name: 'Bundle', injected: 'evil' },
      ],
      [
        'ReorderItemsDto',
        ReorderItemsDto,
        { items: [{ id: '1', order: 0 }], injected: 'evil' },
      ],
      [
        'CreatePlanFeatureDto',
        CreatePlanFeatureDto,
        { name: '24/7 Support', injected: 'evil' },
      ],
      [
        'UpdatePlanFeatureDto',
        UpdatePlanFeatureDto,
        { name: '24/7 Support', injected: 'evil' },
      ],
      [
        'UpsertPlanFeatureValueDto',
        UpsertPlanFeatureValueDto,
        { included: true, value: null, injected: 'evil' },
      ],
      [
        'UpsertSeoDto',
        UpsertSeoDto,
        { title: 'Home', noIndex: false, injected: 'evil' },
      ],
    ] as const)(
      'rejects non-whitelisted properties on %s',
      async (_n, Dto, payload) => {
        await expect(
          pipe.transform(payload, { type: 'body', metatype: Dto }),
        ).rejects.toThrow(BadRequestException);
      },
    );

    it('accepts valid UpsertSeoDto and ReorderItemsDto payloads', async () => {
      await expect(
        pipe.transform(
          { title: 'Pricing', keywords: ['staxis', 'it'], ogImage: null },
          { type: 'body', metatype: UpsertSeoDto },
        ),
      ).resolves.toMatchObject({
        title: 'Pricing',
        keywords: ['staxis', 'it'],
        ogImage: null,
      });

      await expect(
        pipe.transform(
          { items: [{ id: 't1', order: 0 }] },
          { type: 'body', metatype: ReorderItemsDto },
        ),
      ).resolves.toMatchObject({ items: [{ id: 't1', order: 0 }] });
    });
  });
});
