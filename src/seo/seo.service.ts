import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { RevalidateService } from 'src/revalidate/revalidate.service';
import { UpsertSeoDto } from './dto/upsert-seo.dto';

export { UpsertSeoDto };

@Injectable()
export class SeoService {
  constructor(
    private prisma: PrismaService,
    @Optional() private readonly revalidate?: RevalidateService,
  ) {}

  getBySlug(slug: string) {
    return this.prisma.seoPage.findUnique({ where: { slug } });
  }

  getAll() {
    return this.prisma.seoPage.findMany({ orderBy: { slug: 'asc' } });
  }

  async upsert(slug: string, dto: UpsertSeoDto) {
    const page = await this.prisma.seoPage.upsert({
      where: { slug },
      create: { slug, pageLabel: dto.pageLabel ?? slug, ...dto },
      update: dto,
    });
    this.revalidate?.trigger({ tags: ['seo', `seo-${slug}`] });
    return { page, message: 'SEO settings saved' };
  }
}
