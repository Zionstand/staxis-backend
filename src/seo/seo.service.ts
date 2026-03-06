import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';

export interface UpsertSeoDto {
  pageLabel?: string;
  title?: string;
  description?: string;
  keywords?: string[];
  ogTitle?: string;
  ogDescription?: string;
  ogImage?: string;
  twitterCard?: string;
  noIndex?: boolean;
}

@Injectable()
export class SeoService {
  constructor(private prisma: PrismaService) {}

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
    return { page, message: 'SEO settings saved' };
  }
}
