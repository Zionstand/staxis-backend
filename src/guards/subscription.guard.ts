import type { AuthenticatedUser } from 'src/auth/authenticated-request';
import type { Response } from 'express';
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
import { evaluateSubscription } from './subscription.util';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      user?: AuthenticatedUser;
      method: string;
      body?: { category?: string };
      params?: { id?: string };
    }>();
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
    const skipSub = this.reflector.getAllAndOverride<boolean>(
      SKIP_SUBSCRIPTION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (skipSub) return true;

    // Read-only methods are always allowed (dashboard, ticket list, etc.)
    if (READ_METHODS.has(request.method)) return true;

    // Billing/account support is always reachable, even on a lapsed subscription:
    // a customer must be able to open a ticket about the very payment problem that
    // would otherwise lock them out. Scoped to ticket creation with a BILLING
    // category so it can't be abused to bypass the gate on other writes.
    const handlerName = context.getHandler().name;
    if (
      handlerName === 'createTicket' &&
      request.body?.category === 'BILLING'
    ) {
      return true;
    }

    // …and let them continue that conversation: replies to a BILLING ticket are
    // allowed too (the ticket's category is the source of truth here, so it can't
    // be spoofed via the request body).
    if (handlerName === 'replyToTicket' && request.params?.id) {
      const ticket = await this.prisma.ticket.findUnique({
        where: { id: request.params.id },
        select: { category: true },
      });
      if (ticket?.category === 'BILLING') return true;
    }

    // Fetch company subscription status
    const userData = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: {
        company: {
          select: {
            status: true,
            gracePeriodEndsAt: true,
            paymentVerified: true,
            trialEndsAt: true,
          },
        },
      },
    });

    const company = userData?.company ?? null;

    // Entitlement rule lives in one shared place (evaluateSubscription) so this
    // guard and the /user/subscription endpoint that drives the client UI agree.
    const entitlement = evaluateSubscription(company);

    if (entitlement.allowed) {
      // Within the 7-day grace period — allow the write but signal the client.
      if (entitlement.inGrace && entitlement.gracePeriodEndsAt) {
        const res = context.switchToHttp().getResponse<Response>();
        res.setHeader('X-Subscription-Warning', 'grace-period');
        res.setHeader(
          'X-Grace-Period-Ends',
          entitlement.gracePeriodEndsAt.toISOString(),
        );
      }
      return true;
    }

    throw new HttpException(
      {
        statusCode: HttpStatus.PAYMENT_REQUIRED,
        error: 'Payment Required',
        message: entitlement.message,
        subscriptionStatus: entitlement.status,
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }
}
