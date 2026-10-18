import { Module } from '@nestjs/common';
import { AuthModule } from 'src/auth/auth.module';
import { PaymentRateLimitGuard } from './payment-rate-limit.guard';

@Module({
  imports: [AuthModule],
  providers: [PaymentRateLimitGuard],
  exports: [PaymentRateLimitGuard],
})
export class PaystackSecurityModule {}
