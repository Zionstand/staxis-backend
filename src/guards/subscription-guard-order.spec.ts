import { ExecutionContext, HttpException, HttpStatus } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { ClientThrottlerGuard } from 'src/guards/client-throttler.guard';
import { AppModule } from 'src/app.module';
import { AppController } from 'src/app.controller';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { SubscriptionGuard } from 'src/guards/subscription.guard';
import { IS_PUBLIC_KEY } from 'src/decorators/public.decorator';
import { SKIP_SUBSCRIPTION_KEY } from 'src/decorators/skip-subscription.decorator';
import { AuthController } from 'src/auth/auth.controller';
import { UserController } from 'src/user/user.controller';
import { NotificationController } from 'src/notification/notification.controller';
import { TicketController } from 'src/ticket/ticket.controller';
import { ContactController } from 'src/contact/contact.controller';
import { BundlesController, PlansController } from 'src/plans/plans.controller';
import { SeoController } from 'src/seo/seo.controller';
import { SolutionController } from 'src/solution/solution.controller';
import { BlogController } from 'src/blog/blog.controller';
import { CareersController } from 'src/careers/careers.controller';
import { OndemandController } from 'src/ondemand/ondemand.controller';
import { AuditController } from 'src/audit/audit.controller';
import { UploadController } from 'src/upload/upload.controller';
import { PrismaService } from 'src/prisma/prisma.service';

jest.mock('expo-server-sdk', () => ({
  Expo: class {
    static isExpoPushToken = jest.fn().mockReturnValue(true);
    chunkPushNotifications = jest.fn().mockReturnValue([]);
    sendPushNotificationsAsync = jest.fn().mockResolvedValue([]);
  },
}));
jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));

describe('Global APP_GUARD ordering, JwtAuthGuard short-circuit, and SubscriptionGuard enforcement', () => {
  const reflector = new Reflector();

  it('registers APP_GUARD providers in exact order: JwtAuthGuard -> SubscriptionGuard -> ThrottlerGuard', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AppModule,
    ) as Array<{ provide?: unknown; useClass?: unknown }>;

    const appGuards = providers
      .filter((p) => p && p.provide === APP_GUARD)
      .map((p) => p.useClass);

    expect(appGuards).toEqual([
      JwtAuthGuard,
      SubscriptionGuard,
      ClientThrottlerGuard,
    ]);
  });

  it('short-circuits JwtAuthGuard.canActivate when req.user is already populated', () => {
    const guard = new JwtAuthGuard(reflector);
    const superSpy = jest.spyOn(
      Object.getPrototypeOf(JwtAuthGuard.prototype) as {
        canActivate: () => unknown;
      },
      'canActivate',
    );

    const ctx = {
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 'u1', role: 'CLIENT' } }),
      }),
      getHandler: () =>
        Reflect.get(
          TicketController.prototype,
          'createTicket',
        ) as () => unknown,
      getClass: () => TicketController,
    } as unknown as ExecutionContext;

    expect(guard.canActivate(ctx)).toBe(true);
    expect(superSpy).not.toHaveBeenCalled();
    superSpy.mockRestore();
  });

  describe('SubscriptionGuard gating for lapsed CLIENT accounts', () => {
    const lapsedCompany = {
      status: 'PAST_DUE',
      paymentVerified: true,
      trialEndsAt: null,
      gracePeriodEndsAt: new Date(Date.now() - 86_400_000),
      nextBilling: new Date(Date.now() - 86_400_000),
    };
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ company: lapsedCompany }),
      },
      ticket: {
        findUnique: jest.fn(),
      },
    };
    const subGuard = new SubscriptionGuard(
      prisma as unknown as PrismaService,
      reflector,
    );

    const makeCtx = (
      ctrl: new (...args: never[]) => unknown,
      handlerName: string,
      opts: {
        method?: string;
        user?: { id: string; role: string } | undefined;
        body?: Record<string, unknown>;
        params?: Record<string, string>;
      } = {},
    ) => {
      const handler = Reflect.get(ctrl.prototype as object, handlerName) as (
        ...args: unknown[]
      ) => unknown;
      const req = {
        method: opts.method ?? 'POST',
        user: 'user' in opts ? opts.user : { id: 'client-1', role: 'CLIENT' },
        body: opts.body ?? {},
        params: opts.params ?? {},
      };
      const res = { setHeader: jest.fn() };
      return {
        switchToHttp: () => ({
          getRequest: () => req,
          getResponse: () => res,
        }),
        getHandler: () => handler,
        getClass: () => ctrl,
      } as unknown as ExecutionContext;
    };

    beforeEach(() => {
      prisma.user.findUnique.mockResolvedValue({ company: lapsedCompany });
      prisma.ticket.findUnique.mockReset();
    });

    it('blocks a lapsed CLIENT creating a non-billing support ticket with 402 Payment Required', async () => {
      const ctx = makeCtx(TicketController, 'createTicket', {
        method: 'POST',
        body: { category: 'TECHNICAL', subject: 'Down', description: 'Help' },
      });
      await expect(subGuard.canActivate(ctx)).rejects.toThrow(HttpException);
      try {
        await subGuard.canActivate(ctx);
      } catch (err) {
        expect((err as HttpException).getStatus()).toBe(
          HttpStatus.PAYMENT_REQUIRED,
        );
      }
    });

    it('allows a lapsed CLIENT to create and reply to BILLING tickets', async () => {
      const createCtx = makeCtx(TicketController, 'createTicket', {
        method: 'POST',
        body: { category: 'BILLING' },
      });
      await expect(subGuard.canActivate(createCtx)).resolves.toBe(true);

      prisma.ticket.findUnique.mockResolvedValue({ category: 'BILLING' });
      const replyCtx = makeCtx(TicketController, 'replyToTicket', {
        method: 'POST',
        params: { id: 't-1' },
      });
      await expect(subGuard.canActivate(replyCtx)).resolves.toBe(true);
    });

    it.each([
      ['UserController.updateMe', UserController, 'updateMe', 'PATCH'],
      [
        'NotificationController.markAsRead',
        NotificationController,
        'markAsRead',
        'PATCH',
      ],
      [
        'NotificationController.remove',
        NotificationController,
        'remove',
        'DELETE',
      ],
      [
        'UploadController.uploadProfilePicture',
        UploadController,
        'uploadProfilePicture',
        'POST',
      ],
      [
        'OndemandController.createOrder',
        OndemandController,
        'createOrder',
        'POST',
      ],
      [
        'AuthController.resendVerification',
        AuthController,
        'resendVerification',
        'POST',
      ],
    ] as const)(
      'permits a lapsed CLIENT on %s via @SkipSubscriptionCheck()',
      async (_label, Ctrl, methodName, httpMethod) => {
        const ctx = makeCtx(Ctrl, methodName, { method: httpMethod });
        await expect(subGuard.canActivate(ctx)).resolves.toBe(true);
      },
    );
  });

  describe('@Public() and @SkipSubscriptionCheck() controller audit', () => {
    it.each([
      ['AppController.health', AppController, 'health'],
      ['AppController.getHello', AppController, 'getHello'],
      ['ContactController.submit', ContactController, 'submit'],
      ['PlansController.getAll', PlansController, 'getAll'],
      ['BundlesController.getAll', BundlesController, 'getAll'],
      ['SeoController.getBySlug', SeoController, 'getBySlug'],
      ['SolutionController.list', SolutionController, 'list'],
      ['SolutionController.getBySlug', SolutionController, 'getBySlug'],
      ['BlogController.getPublishedPosts', BlogController, 'getPublishedPosts'],
      [
        'BlogController.getPublishedPostBySlug',
        BlogController,
        'getPublishedPostBySlug',
      ],
      ['CareersController.listPublic', CareersController, 'listPublic'],
      ['CareersController.getPublic', CareersController, 'getPublic'],
      [
        'AuditController.getPublicQuestions',
        AuditController,
        'getPublicQuestions',
      ],
      ['AuditController.submitAudit', AuditController, 'submitAudit'],
      ['AuthController.login', AuthController, 'login'],
      ['AuthController.registerUser', AuthController, 'registerUser'],
      ['AuthController.logout', AuthController, 'logout'],
      ['AuthController.verifyEmail', AuthController, 'verifyEmail'],
      ['AuthController.forgotPassword', AuthController, 'forgotPassword'],
      ['AuthController.verifyCode', AuthController, 'verifyCode'],
      ['AuthController.refresh', AuthController, 'refresh'],
      ['AuthController.setNewPassword', AuthController, 'setNewPassword'],
      ['AuthController.googleExchange', AuthController, 'googleExchange'],
      ['AuthController.googleIdToken', AuthController, 'googleIdToken'],
      ['OndemandController.getCatalogue', OndemandController, 'getCatalogue'],
      [
        'OndemandController.createGuestRequest',
        OndemandController,
        'createGuestRequest',
      ],
      ['OndemandController.trackByToken', OndemandController, 'trackByToken'],
      [
        'OndemandController.approveByToken',
        OndemandController,
        'approveByToken',
      ],
      [
        'OndemandController.payRequestByToken',
        OndemandController,
        'payRequestByToken',
      ],
      [
        'OndemandController.initializeRequestByToken',
        OndemandController,
        'initializeRequestByToken',
      ],
      [
        'OndemandController.createGuestOrder',
        OndemandController,
        'createGuestOrder',
      ],
      [
        'OndemandController.trackOrderByToken',
        OndemandController,
        'trackOrderByToken',
      ],
      ['OndemandController.payGuestOrder', OndemandController, 'payGuestOrder'],
      [
        'OndemandController.initializeOrderByToken',
        OndemandController,
        'initializeOrderByToken',
      ],
    ] as const)('%s is explicitly marked @Public()', (_label, Ctrl, method) => {
      const handler = Reflect.get(Ctrl.prototype, method) as (
        ...args: unknown[]
      ) => unknown;
      const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        handler,
        Ctrl,
      ]);
      expect(isPublic).toBe(true);
    });

    it('keeps AuthController.resendVerification JWT-protected (not @Public)', () => {
      const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        Reflect.get(
          AuthController.prototype,
          'resendVerification',
        ) as () => unknown,
        AuthController,
      ]);
      expect(isPublic).toBeFalsy();
    });

    it('marks UserController and NotificationController with class-level @SkipSubscriptionCheck', () => {
      expect(Reflect.getMetadata(SKIP_SUBSCRIPTION_KEY, UserController)).toBe(
        true,
      );
      expect(
        Reflect.getMetadata(SKIP_SUBSCRIPTION_KEY, NotificationController),
      ).toBe(true);
    });
  });
});
