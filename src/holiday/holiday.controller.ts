import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { RequirePosition } from 'src/decorators/require-position.decorator';
import { AdminGuard } from 'src/guards/admin.guard';
import { HolidayService } from './holiday.service';
import { lagosToday } from './nigerian-holidays';
import { SetHolidayDateDto, UpdateHolidayCampaignDto } from './dto/holiday.dto';

@Controller('holidays')
export class HolidayController {
  constructor(private readonly holidays: HolidayService) {}

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get()
  list(@Query('year') year?: string) {
    const y = Number(year);
    const thisYear = lagosToday().getUTCFullYear();
    return this.holidays.list(
      Number.isInteger(y) && y >= thisYear - 1 && y <= thisYear + 2
        ? y
        : thisYear,
    );
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Patch('campaigns/:id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateHolidayCampaignDto,
  ) {
    return this.holidays.updateCampaign(id, dto);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Post('dates')
  @HttpCode(HttpStatus.OK)
  setDate(@Body() dto: SetHolidayDateDto, @Req() req: AuthenticatedRequest) {
    return this.holidays.setDate(dto, req.user.id);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Post('occurrences/:id/approve')
  @HttpCode(HttpStatus.OK)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.holidays.approve(id, req.user.id);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Post('occurrences/:id/skip')
  @HttpCode(HttpStatus.OK)
  skip(@Param('id', ParseUUIDPipe) id: string) {
    return this.holidays.skip(id);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Post('occurrences/:id/retry')
  @HttpCode(HttpStatus.OK)
  retry(@Param('id', ParseUUIDPipe) id: string) {
    return this.holidays.retry(id);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post('campaigns/:id/test')
  @HttpCode(HttpStatus.OK)
  test(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.holidays.sendTest(id, req.user.id);
  }
}
