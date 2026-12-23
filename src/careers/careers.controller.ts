import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Public } from 'src/decorators/public.decorator';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { RequirePosition } from 'src/decorators/require-position.decorator';
import { AdminGuard } from 'src/guards/admin.guard';
import { CareersService } from './careers.service';
import {
  CreateJobOpeningDto,
  UpdateJobOpeningDto,
} from './dto/job-opening.dto';

@Controller()
export class CareersController {
  constructor(private readonly careers: CareersService) {}

  // ── Public ─────────────────────────────────────────────────────────────────

  @Public()
  @Get('careers')
  listPublic() {
    return this.careers.listPublic();
  }

  @Public()
  @Get('careers/:slug')
  getPublic(@Param('slug') slug: string) {
    return this.careers.getPublic(slug);
  }

  // ── Admin (ADMIN and SUPER_ADMIN) ──────────────────────────────────────────

  @Get('a/careers')
  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  listAdmin() {
    return this.careers.listAdmin();
  }

  @Post('a/careers')
  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @HttpCode(HttpStatus.CREATED)
  create(@Body() dto: CreateJobOpeningDto) {
    return this.careers.create(dto);
  }

  @Patch('a/careers/:id')
  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateJobOpeningDto,
  ) {
    return this.careers.update(id, dto);
  }

  @Patch('a/careers/:id/publish')
  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  publish(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.publish(id);
  }

  @Patch('a/careers/:id/unpublish')
  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  unpublish(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.unpublish(id);
  }

  @Patch('a/careers/:id/close')
  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  close(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.close(id);
  }

  @Delete('a/careers/:id')
  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.careers.remove(id);
  }
}
