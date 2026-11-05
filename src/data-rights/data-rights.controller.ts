import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { DataRequestStatus } from 'generated/prisma/enums';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { RequirePosition } from 'src/decorators/require-position.decorator';
import { AdminGuard } from 'src/guards/admin.guard';
import { DataRightsService } from './data-rights.service';
import {
  CloseDataRequestDto,
  CreateDataRequestDto,
} from './dto/data-rights.dto';

// Staff handle a person's data requests here. Super admins and admins only.
@Controller('admin/data-requests')
@UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
@RequirePosition('SUPER_ADMIN', 'ADMIN')
export class DataRightsController {
  constructor(private readonly rights: DataRightsService) {}

  @Get()
  list(@Query('status') status?: string) {
    if (status && !(status in DataRequestStatus))
      throw new BadRequestException('Unknown status');
    return this.rights.list(status as DataRequestStatus | undefined);
  }

  @Post()
  create(@Body() dto: CreateDataRequestDto, @Req() req: AuthenticatedRequest) {
    return this.rights.createRequest(dto, req.user.id);
  }

  @Get(':id/export')
  export(@Param('id', ParseUUIDPipe) id: string) {
    return this.rights.exportFor(id);
  }

  // Erases the requester's account, then closes the request.
  @Post(':id/erase')
  @HttpCode(HttpStatus.OK)
  async erase(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseDataRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const request = await this.rights.requestFor(id);
    if (!request.userId)
      throw new BadRequestException('No account matches this request');
    const result = await this.rights.erase(request.userId);
    await this.rights.complete(id, 'COMPLETED', dto.note, req.user.id);
    return result;
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  complete(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseDataRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.rights.complete(id, 'COMPLETED', dto.note, req.user.id);
  }

  @Post(':id/refuse')
  @HttpCode(HttpStatus.OK)
  refuse(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseDataRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.rights.complete(id, 'REFUSED', dto.note, req.user.id);
  }
}
