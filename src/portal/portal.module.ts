import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthModule } from 'src/auth/auth.module';
import { PrismaModule } from 'src/prisma/prisma.module';
import { PortalHandoffController } from './portal-handoff.controller';
import { PortalHandoffService } from './portal-handoff.service';
import { PortalNotifyService } from './portal-notify.service';
import { PortalSyncController } from './portal-sync.controller';
import { PortalSyncGuard } from './portal-sync.guard';
import { PortalSyncService } from './portal-sync.service';

@Module({
  imports: [AuthModule, PrismaModule, JwtModule.register({})],
  controllers: [PortalHandoffController, PortalSyncController],
  providers: [
    PortalHandoffService,
    PortalSyncService,
    PortalSyncGuard,
    PortalNotifyService,
  ],
})
export class PortalModule {}
