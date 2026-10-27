import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthModule } from 'src/auth/auth.module';
import { PrismaModule } from 'src/prisma/prisma.module';
import { PortalHandoffController } from './portal-handoff.controller';
import { PortalHandoffService } from './portal-handoff.service';

@Module({
  imports: [AuthModule, PrismaModule, JwtModule.register({})],
  controllers: [PortalHandoffController],
  providers: [PortalHandoffService],
})
export class PortalModule {}
