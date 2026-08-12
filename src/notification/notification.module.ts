import { Module } from '@nestjs/common';
import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { NotificationListener } from './notification.listener';
import { PushService } from './push.service';

@Module({
  imports: [PrismaModule],
  controllers: [NotificationController],
  providers: [NotificationService, NotificationListener, PushService],
  exports: [NotificationService, PushService],
})
export class NotificationModule {}
