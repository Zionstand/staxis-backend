import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { BankTransferLifecycleService } from './bank-transfer-lifecycle.service';
import { AuthModule } from 'src/auth/auth.module';
import { InvoiceModule } from 'src/invoice/invoice.module';
import { PaystackSecurityModule } from 'src/paystack/paystack-security.module';

@Module({
  imports: [AuthModule, InvoiceModule, PaystackSecurityModule],
  controllers: [PaymentController],
  providers: [PaymentService, BankTransferLifecycleService],
  exports: [PaymentService],
})
export class PaymentModule {}
