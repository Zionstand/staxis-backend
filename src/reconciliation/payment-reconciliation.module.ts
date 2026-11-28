import { Module } from '@nestjs/common';
import { AuthModule } from 'src/auth/auth.module';
import { PaymentModule } from 'src/payment/payment.module';
import { OndemandModule } from 'src/ondemand/ondemand.module';
import { PAYMENT_RECONCILER } from './payment-reconciler';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaystackWebhookService } from './paystack-webhook.service';
import {
  PAYMENT_RECOVERY,
  PaystackWebhookController,
} from './paystack-webhook.controller';
import { PaymentAdminController } from './payment-admin.controller';
import { PaymentAdminService } from './payment-admin.service';
import { PaymentReconciliationScheduler } from './payment-reconciliation.scheduler';

@Module({
  imports: [AuthModule, PaymentModule, OndemandModule],
  controllers: [PaystackWebhookController, PaymentAdminController],
  providers: [
    PaymentReconciliationService,
    { provide: PAYMENT_RECONCILER, useExisting: PaymentReconciliationService },
    PaystackWebhookService,
    PaymentAdminService,
    PaymentReconciliationScheduler,
    { provide: PAYMENT_RECOVERY, useExisting: PaymentReconciliationScheduler },
  ],
})
export class PaymentReconciliationModule {}
