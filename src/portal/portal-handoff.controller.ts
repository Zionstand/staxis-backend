import { Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { PortalHandoffService } from './portal-handoff.service';

// POST /portal/sso/handoff, for a signed-in person. A lapsed subscription does not block it:
// domains and hosting are billed separately in the portal.
@UseGuards(JwtAuthGuard)
@Controller('portal')
export class PortalHandoffController {
  constructor(private readonly handoff: PortalHandoffService) {}

  @Get('sso/status')
  status() {
    return { enabled: this.handoff.isEnabled() };
  }

  @Post('sso/handoff')
  @SkipSubscriptionCheck()
  create(@Req() req: { user: { id: string } }) {
    return this.handoff.createHandoff(req.user.id);
  }
}
