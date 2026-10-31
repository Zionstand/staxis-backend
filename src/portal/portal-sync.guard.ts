import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

// Lets the portal's API read company and plan details. It is a server to server key, not a
// person's login: `Authorization: Bearer <PORTAL_SYNC_SECRET>`. With the secret unset (or too
// short) the routes do not exist, so nothing is exposed until it is switched on.
@Injectable()
export class PortalSyncGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const secret = process.env.PORTAL_SYNC_SECRET;
    if (!secret || secret.length < 32) throw new NotFoundException();

    const header = context.switchToHttp().getRequest<Request>()
      .headers.authorization;
    const given = Buffer.from(
      typeof header === 'string' && header.startsWith('Bearer ')
        ? header.slice(7)
        : '',
    );
    const expected = Buffer.from(secret);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException();
    }
    return true;
  }
}
