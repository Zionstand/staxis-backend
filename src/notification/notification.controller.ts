import type { AuthenticatedUser } from 'src/auth/authenticated-request';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { NotificationService } from './notification.service';
import { PushService } from './push.service';
import { QueryNotificationsDto } from './dto/query-notifications.dto';
import {
  RegisterPushTokenDto,
  RemovePushTokenDto,
} from './dto/register-push-token.dto';
import { CurrentUser } from '../decorators/current-user.decorator';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';

@UseGuards(JwtAuthGuard)
@SkipSubscriptionCheck()
@Controller('notifications')
export class NotificationController {
  constructor(
    private readonly notificationService: NotificationService,
    private readonly push: PushService,
  ) {}

  // Registering/removing a device token must work regardless of subscription
  // status — a past-due user still needs payment-reminder pushes.
  @Post('push-token')
  registerPushToken(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RegisterPushTokenDto,
  ) {
    return this.push.registerToken(user.id, dto.token, dto.platform);
  }

  @Delete('push-token')
  removePushToken(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RemovePushTokenDto,
  ) {
    return this.push.removeToken(user.id, dto.token);
  }

  // Diagnostic: sends a test push to the caller's own devices. Reports the
  // number of registered tokens so the client can distinguish "no device
  // registered" from "sent but not delivered" (a credentials issue).
  @Post('push-test')
  sendTestPush(@CurrentUser() user: AuthenticatedUser) {
    return this.push.sendTest(user.id);
  }

  @Get()
  findAll(
    @CurrentUser() user: AuthenticatedUser,
    @Query() dto: QueryNotificationsDto,
  ) {
    return this.notificationService.findForUser(
      user.id,
      user.companyId ?? null,
      dto,
    );
  }

  @Get('unread-count')
  unreadCount(@CurrentUser() user: AuthenticatedUser) {
    return this.notificationService.getUnreadCount(
      user.id,
      user.companyId ?? null,
    );
  }

  @Patch(':id/read')
  markAsRead(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.notificationService.markAsRead(
      id,
      user.id,
      user.companyId ?? null,
    );
  }

  @Patch('read-all')
  markAllAsRead(@CurrentUser() user: AuthenticatedUser) {
    return this.notificationService.markAllAsRead(
      user.id,
      user.companyId ?? null,
    );
  }

  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.notificationService.remove(id, user.id);
  }
}
