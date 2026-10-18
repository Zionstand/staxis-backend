import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ContactStatus } from 'generated/prisma/enums';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { RequirePosition } from 'src/decorators/require-position.decorator';
import { ContactService } from './contact.service';
import { UpdateContactStatusDto } from './dto/update-contact.dto';

// Staff inbox for contact-form messages. Any admin position may triage them.
@UseGuards(JwtAuthGuard, PositionGuard)
@RequirePosition('SUPER_ADMIN', 'ADMIN', 'MODERATOR')
@Controller('admin/contact')
export class AdminContactController {
  constructor(private readonly contact: ContactService) {}

  @Get()
  list(@Query('status') status?: ContactStatus) {
    return this.contact.list(status);
  }

  @Get('unread-count')
  unreadCount() {
    return this.contact.unreadCount();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.contact.get(id);
  }

  @Patch(':id/status')
  updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateContactStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.contact.updateStatus(id, dto, req.user.id);
  }
}
