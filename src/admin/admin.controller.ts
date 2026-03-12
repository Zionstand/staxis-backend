import {
  Body,
  Controller,
  Get,
  Patch,
  Param,
  Query,
  UseGuards,
  Post,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { CreateAdminDto } from './dto/create-admin.dto';
import { Public } from 'src/decorators/public.decorator';

@UseGuards(JwtAuthGuard)
@Controller('admin')
export class AdminController {
  constructor(private adminService: AdminService) {}

  @Get('subscribers')
  getSubscribers(@Query('search') search?: string) {
    return this.adminService.getSubscribers(search);
  }

  @Get('subscribers/:companyId')
  getSubscriberDetail(@Param('companyId') companyId: string) {
    return this.adminService.getSubscriberDetail(companyId);
  }

  @Get('stats')
  getStats() {
    return this.adminService.getStats();
  }

  @Patch('subscribers/:companyId/status')
  updateStatus(
    @Param('companyId') companyId: string,
    @Body('status') status: 'ACTIVE' | 'PAST_DUE' | 'CANCELLED',
  ) {
    return this.adminService.updateSubscriptionStatus(companyId, status);
  }

  @Post('create')
  @Public()
  @HttpCode(HttpStatus.CREATED)
  async createAdmin(@Body() createAdminDto: CreateAdminDto) {
    return this.adminService.createAdmin(createAdminDto);
  }
}
