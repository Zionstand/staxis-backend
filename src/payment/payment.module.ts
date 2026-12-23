import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { PaymentCheckoutService } from './payment-checkout.service';
import { PaymentReceiptService } from './payment-receipt.service';
import { PaymentSettlementService } from './payment-settlement.service';
import { SubscriptionActivationService } from './subscription-activation.service';
import { RecurringSettlementService } from './recurring-settlement.service';
import { PendingPaymentService } from './pending-payment.service';
import { BankTransferService } from './bank-transfer.service';
import { RenewalAgreementService } from './renewal-agreement.service';
import { SubscriptionEventService } from './subscription-event.service';
import { BankTransferLifecycleService } from './bank-transfer-lifecycle.service';
import { AuthModule } from 'src/auth/auth.module';
import { InvoiceModule } from 'src/invoice/invoice.module';
import { PaystackSecurityModule } from 'src/paystack/paystack-security.module';

@Module({
  imports: [AuthModule, InvoiceModule, PaystackSecurityModule],
  controllers: [PaymentController],
  providers: [
    PaymentService,
    BankTransferLifecycleService,
    PaymentCheckoutService,
    PaymentReceiptService,
    PaymentSettlementService,
    SubscriptionActivationService,
    RecurringSettlementService,
    PendingPaymentService,
    BankTransferService,
    RenewalAgreementService,
    SubscriptionEventService,
  ],
  exports: [PaymentService],
})
export class PaymentModule {}
