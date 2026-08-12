import { Module } from '@nestjs/common';
import { AuthModule } from 'src/auth/auth.module';
import { PrismaModule } from 'src/prisma/prisma.module';
import {
  ReengagementAdminController,
  ReengagementPublicController,
} from './reengagement.controller';
import { ReengagementService } from './reengagement.service';

/**
 * Lifecycle re-engagement drips. ScheduleModule.forRoot() is registered once in
 * SchedulerModule and its explorer scans every provider in the app, so the
 * @Cron decorators here are picked up without registering it again.
 */
@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [ReengagementPublicController, ReengagementAdminController],
  providers: [ReengagementService],
  exports: [ReengagementService],
})
export class ReengagementModule {}
