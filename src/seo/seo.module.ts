import { Module } from '@nestjs/common';
import { SeoController } from './seo.controller';
import { AdminSeoController } from './admin-seo.controller';
import { SeoService } from './seo.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { AuthModule } from 'src/auth/auth.module';

@Module({
  imports: [AuthModule],
  controllers: [SeoController, AdminSeoController],
  providers: [SeoService, PrismaService],
})
export class SeoModule {}
