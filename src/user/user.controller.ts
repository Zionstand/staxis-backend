import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import {
  Body,
  Controller,
  Get,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { UserService } from './user.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { UpdateCompanyDto } from './dto/update-company.dto';

@UseGuards(JwtAuthGuard)
@SkipSubscriptionCheck()
@Controller('user')
export class UserController {
  constructor(private userService: UserService) {}

  @Get('me')
  getMe(@Req() req: AuthenticatedRequest) {
    return this.userService.getMe(req.user.id);
  }

  @Patch('me')
  updateMe(@Req() req: AuthenticatedRequest, @Body() dto: UpdateMeDto) {
    return this.userService.updateMe(req.user.id, dto);
  }

  @Patch('company')
  updateMyCompany(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateCompanyDto,
  ) {
    return this.userService.updateMyCompany(req.user.id, dto);
  }

  @Patch('password')
  changePassword(
    @Req() req: AuthenticatedRequest,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.userService.changePassword(
      req.user.id,
      dto.currentPassword,
      dto.newPassword,
      dto.confirmPassword,
    );
  }

  @Get('subscription')
  getSubscription(@Req() req: AuthenticatedRequest) {
    return this.userService.getSubscriptionStatus(req.user.id);
  }

  @Get('dashboard')
  getDashboard(@Req() req: AuthenticatedRequest) {
    return this.userService.getDashboardData(req.user.id);
  }

  @Get('transactions')
  getTransactions(
    @Req() req: AuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.userService.getTransactions(
      req.user.id,
      Number(page) || 1,
      Number(limit) || 20,
    );
  }

  @Get('my-managers')
  getMyManagers(@Req() req: AuthenticatedRequest) {
    return this.userService.getMyManagers(req.user.id);
  }
}
