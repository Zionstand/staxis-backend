import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthRateLimitService } from 'src/auth/auth-rate-limit.service';

// All attempts count, including successful ones. Account limits apply even if
// the account does not exist, so the limiter does not reveal registration.
const POLICIES: Record<string, { ip: number; account?: number }> = {
  login: { ip: 30, account: 10 },
  registerUser: { ip: 10, account: 5 },
  forgotPassword: { ip: 10, account: 3 },
  verifyCode: { ip: 30, account: 10 },
  setNewPassword: { ip: 30, account: 10 },
  refresh: { ip: 100 },
  googleExchange: { ip: 30 },
  googleIdToken: { ip: 30 },
};

@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  constructor(private readonly limits: AuthRateLimitService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const route = context.getHandler().name;
    const policy = POLICIES[route];
    if (!policy) return true; // Logout must remain available.
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    // Express resolves req.ip using the explicit trusted-proxy configuration.
    // Never accept a client-supplied x-forwarded-for/app-secret directly.
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const check = async (scope: string, identity: string, maximum: number) => {
      const result = await this.limits.consume(
        scope,
        identity,
        maximum,
        15 * 60,
      );
      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfter));
        throw new HttpException(
          'Too many attempts. Please try again later.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    };
    await check('auth:ip', ip, 150);
    await check(`auth:${route}:ip`, ip, policy.ip);
    const body: unknown = req.body;
    const email =
      body && typeof body === 'object' && 'email' in body
        ? body.email
        : undefined;
    if (policy.account && typeof email === 'string' && email.length <= 320) {
      await check(
        `auth:${route}:account`,
        email.trim().toLowerCase(),
        policy.account,
      );
    }
    return true;
  }
}
