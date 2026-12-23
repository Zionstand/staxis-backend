import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { clientIp } from 'src/config/client-ip';

/** ThrottlerGuard that counts per caller, not per hosting proxy. */
@Injectable()
export class ClientThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, any>): Promise<string> {
    // super keeps the library's IPv6 subnet grouping.
    return super.getTracker({ ip: clientIp(req as Request) });
  }
}
