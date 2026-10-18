import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthRateLimitService } from 'src/auth/auth-rate-limit.service';

@Injectable()
export class PaymentRateLimitGuard implements CanActivate {
  constructor(private readonly budgets: AuthRateLimitService) {}
  async canActivate(context: ExecutionContext) {
    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: { id: string } }>();
    if (!['POST', 'PATCH', 'DELETE'].includes(request.method)) return true;
    const operation = /\/initialize\/?$/.test(request.path)
      ? 'initialize'
      : /\/cancel\/?$/.test(request.path)
        ? 'cancel'
        : 'verify';
    const ip = request.ip || request.socket?.remoteAddress || 'unknown';
    const token = request.params?.token;
    const id = request.params?.id;
    const identity =
      request.user?.id ||
      (typeof token === 'string' ? token : typeof id === 'string' ? id : ip);
    const ipBudget = await this.budgets.consume(
      `payment-ip:${operation}`,
      ip,
      500,
      600,
    );
    const accountBudget = await this.budgets.consume(
      `payment-identity:${operation}`,
      identity,
      operation === 'verify' ? 60 : 10,
      600,
    );
    if (!ipBudget.allowed || !accountBudget.allowed) {
      const retryAfter = Math.max(
        ipBudget.retryAfter,
        accountBudget.retryAfter,
      );
      context
        .switchToHttp()
        .getResponse<Response>()
        .setHeader('Retry-After', retryAfter);
      throw new HttpException(
        {
          code: 'PAYMENT_RATE_LIMITED',
          message:
            'Too many payment attempts. Please wait before trying again.',
          retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
