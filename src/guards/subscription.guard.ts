import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from 'src/prisma/prisma.service';
import { IS_PUBLIC_KEY } from 'src/decorators/public.decorator';
import { SKIP_SUBSCRIPTION_KEY } from 'src/decorators/skip-subscription.decorator';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    // Not authenticated — let JwtAuthGuard handle it
    if (!user) return true;

    // Admins are never gated
    if (user.role === 'ADMIN') return true;

    // Public routes bypass
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    // Routes explicitly opted out (e.g. payment/verify so expired users can pay)
    const skipSub = this.reflector.getAllAndOverride<boolean>(SKIP_SUBSCRIPTION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skipSub) return true;

    // Read-only methods are always allowed (dashboard, ticket list, etc.)
    if (READ_METHODS.has(request.method)) return true;

    // Fetch company subscription status
    const userData = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: {
        company: {
          select: { status: true, gracePeriodEndsAt: true },
        },
      },
    });

    const company = userData?.company;

    // No company yet (mid-onboarding) — allow through
    if (!company) return true;

    const { status, gracePeriodEndsAt } = company;

    if (status === 'ACTIVE' || status === 'TRIAL') return true;

    if (status === 'PAST_DUE') {
      const now = new Date();
      // Within the 7-day grace period — allow writes but signal the client
      if (gracePeriodEndsAt && gracePeriodEndsAt > now) {
        const res = context.switchToHttp().getResponse();
        res.setHeader('X-Subscription-Warning', 'grace-period');
        res.setHeader(
          'X-Grace-Period-Ends',
          gracePeriodEndsAt.toISOString(),
        );
        return true;
      }
    }

    // PAST_DUE (grace expired) or CANCELLED
    throw new HttpException(
      {
        statusCode: HttpStatus.PAYMENT_REQUIRED,
        error: 'Payment Required',
        message:
          status === 'CANCELLED'
            ? 'Your subscription has been cancelled. Please resubscribe to continue.'
            : 'Your subscription has expired. Renew your plan to continue using this feature.',
        subscriptionStatus: status,
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }
}
