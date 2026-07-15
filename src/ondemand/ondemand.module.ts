import { Module } from '@nestjs/common';
import { AuthModule } from 'src/auth/auth.module';
import { OndemandService } from './ondemand.service';
import { OndemandController } from './ondemand.controller';
import { AdminOndemandController } from './admin-ondemand.controller';

@Module({
  imports: [AuthModule],
  controllers: [OndemandController, AdminOndemandController],
  providers: [OndemandService],
})
export class OndemandModule {}
