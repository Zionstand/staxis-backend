import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { Public } from 'src/decorators/public.decorator';
import { SeoService } from './seo.service';

@Public()
@Controller('seo')
export class SeoController {
  constructor(private seo: SeoService) {}

  @Get(':slug')
  async getBySlug(@Param('slug') slug: string) {
    const page = await this.seo.getBySlug(slug);
    if (!page) throw new NotFoundException('SEO page not found');
    return page;
  }
}
