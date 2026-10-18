import {
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Param,
  Query,
  Req,
  UseGuards,
  Post,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { AdminPosition } from 'generated/prisma/enums';
import { AdminService } from './admin.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { RequirePosition } from 'src/decorators/require-position.decorator';
import { CreateAdminDto } from './dto/create-admin.dto';
import { AdminGuard } from 'src/guards/admin.guard';

@UseGuards(JwtAuthGuard)
@Controller('admin')
export class AdminController {
  constructor(private adminService: AdminService) {}

  @Get('subscribers')
  @UseGuards(AdminGuard)
  getSubscribers(@Query('search') search?: string) {
    return this.adminService.getSubscribers(search);
  }

  @Get('subscribers/:companyId')
  @UseGuards(AdminGuard)
  getSubscriberDetail(@Param('companyId') companyId: string) {
    return this.adminService.getSubscriberDetail(companyId);
  }

  @Get('stats')
  @UseGuards(AdminGuard)
  getStats() {
    return this.adminService.getStats();
  }

  @Patch('subscribers/:companyId/status')
  @UseGuards(PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  updateStatus(
    @Param('companyId') companyId: string,
    @Body('status') status: 'ACTIVE' | 'PAST_DUE' | 'CANCELLED',
  ) {
    return this.adminService.updateSubscriptionStatus(companyId, status);
  }

  @Post('create')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PositionGuard)
  @RequirePosition('SUPER_ADMIN')
  async createAdmin(@Body() createAdminDto: CreateAdminDto) {
    return this.adminService.createAdmin(createAdminDto);
  }

  // ─── Admin Team ─────────────────────────────────────────────────────────────

  @Get('team')
  @UseGuards(AdminGuard)
  getAdminTeam() {
    return this.adminService.getAdminTeam();
  }

  // ─── Team management (Super Admin only) ──────────────────────────────────────

  @Patch('team/:adminId/role')
  @UseGuards(PositionGuard)
  @RequirePosition('SUPER_ADMIN')
  updateAdminRole(
    @Param('adminId') adminId: string,
    @Body('position') position: AdminPosition,
    @Req() req: { user: { id: string } },
  ) {
    return this.adminService.updateAdminRole(adminId, position, req.user.id);
  }

  @Delete('team/:adminId')
  @UseGuards(PositionGuard)
  @RequirePosition('SUPER_ADMIN')
  deleteAdmin(
    @Param('adminId') adminId: string,
    @Req() req: { user: { id: string } },
  ) {
    return this.adminService.deleteAdmin(adminId, req.user.id);
  }

  // ─── IT Manager Assignment (Super Admin only) ────────────────────────────────

  @Get('subscribers/:companyId/managers')
  @UseGuards(AdminGuard)
  getCompanyManagers(@Param('companyId') companyId: string) {
    return this.adminService.getCompanyManagers(companyId);
  }

  @Post('subscribers/:companyId/managers')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PositionGuard)
  @RequirePosition('SUPER_ADMIN')
  assignManager(
    @Param('companyId') companyId: string,
    @Body('adminId') adminId: string,
    @Req() req: { user: { id: string } },
  ) {
    return this.adminService.assignManager(companyId, adminId, req.user.id);
  }

  @Delete('subscribers/:companyId/managers/:adminId')
  @UseGuards(PositionGuard)
  @RequirePosition('SUPER_ADMIN')
  removeManager(
    @Param('companyId') companyId: string,
    @Param('adminId') adminId: string,
    @Req() req: { user: { id: string } },
  ) {
    return this.adminService.removeManager(companyId, adminId, req.user.id);
  }
}
