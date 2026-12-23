import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from 'src/decorators/public.decorator';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { PortalSyncGuard } from './portal-sync.guard';
import { PortalSyncService } from './portal-sync.service';

// Read-only company and plan details for the portal's API. Public to the global guards because
// the caller is a service, not a signed-in person; PortalSyncGuard is the only gate.
@Public()
@SkipSubscriptionCheck()
@SkipThrottle()
@UseGuards(PortalSyncGuard)
@Controller('portal/sync')
export class PortalSyncController {
  constructor(private readonly sync: PortalSyncService) {}

  @Get('companies')
  search(@Query('q') q?: string) {
    return this.sync.search((q ?? '').slice(0, 100));
  }

  @Get('plans')
  plans() {
    return this.sync.plans();
  }

  @Get('staff')
  staff() {
    return this.sync.staff();
  }

  // ?days=1..31 (default 7): companies first paid in that window.
  @Get('first-paid')
  firstPaid(@Query('days') days?: string) {
    const n = Number.parseInt(days ?? '', 10);
    return this.sync.firstPaid(
      Number.isFinite(n) ? Math.min(Math.max(n, 1), 31) : 7,
    );
  }

  @Get('companies/:id')
  one(@Param('id', ParseUUIDPipe) id: string) {
    return this.sync.one(id);
  }
}
