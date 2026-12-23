import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { SeoService } from './seo.service';
import { UpsertSeoDto } from './dto/upsert-seo.dto';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { AdminGuard } from 'src/guards/admin.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { RequirePosition } from 'src/decorators/require-position.decorator';

@Controller('admin/seo')
@UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
@RequirePosition('SUPER_ADMIN', 'ADMIN')
export class AdminSeoController {
  constructor(private seo: SeoService) {}

  @Get()
  getAll() {
    return this.seo.getAll();
  }

  @Patch(':slug')
  upsert(@Param('slug') slug: string, @Body() dto: UpsertSeoDto) {
    return this.seo.upsert(slug, dto);
  }
}
