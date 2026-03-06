import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { SeoService, UpsertSeoDto } from './seo.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';

@Controller('admin/seo')
@UseGuards(JwtAuthGuard)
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
