import { Module } from '@nestjs/common';
import { AuthModule } from 'src/auth/auth.module';
import { MailModule } from 'src/mail/mail.module';
import { InvoiceModule } from 'src/invoice/invoice.module';
import { NotificationModule } from 'src/notification/notification.module';
import { PaystackSecurityModule } from 'src/paystack/paystack-security.module';
import { OndemandService } from './ondemand.service';
import { OndemandBillingService } from './ondemand-billing.service';
import { OndemandController } from './ondemand.controller';
import { AdminOndemandController } from './admin-ondemand.controller';

@Module({
  imports: [
    AuthModule,
    MailModule,
    InvoiceModule,
    NotificationModule,
    PaystackSecurityModule,
  ],
  controllers: [OndemandController, AdminOndemandController],
  providers: [OndemandService, OndemandBillingService],
  exports: [OndemandService],
})
export class OndemandModule {}
