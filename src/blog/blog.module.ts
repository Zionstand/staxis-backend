import { Module } from '@nestjs/common';
import { BlogController } from './blog.controller';
import { AuthModule } from 'src/auth/auth.module';
import { BlogService } from './blog.service';
import { AdminGuard } from 'src/guards/admin.guard';

@Module({
  imports: [AuthModule],
  controllers: [BlogController],
  providers: [BlogService, AdminGuard],
})
export class BlogModule {}
