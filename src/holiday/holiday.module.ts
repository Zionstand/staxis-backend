import { Module } from '@nestjs/common';
import { AuthModule } from 'src/auth/auth.module';
import { ReengagementModule } from 'src/reengagement/reengagement.module';
import { HolidayController } from './holiday.controller';
import { HolidayService } from './holiday.service';

@Module({
  imports: [AuthModule, ReengagementModule],
  controllers: [HolidayController],
  providers: [HolidayService],
})
export class HolidayModule {}
