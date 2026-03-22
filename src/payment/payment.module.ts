import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { AuthModule } from 'src/auth/auth.module';
import { InvoiceModule } from 'src/invoice/invoice.module';

@Module({
  imports: [AuthModule, InvoiceModule],
  controllers: [PaymentController],
  providers: [PaymentService],
})
export class PaymentModule {}
