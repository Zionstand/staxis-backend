import { EventEmitter2 } from '@nestjs/event-emitter';
import { InvoiceService } from 'src/invoice/invoice.service';
import { MailService } from 'src/mail/mail.service';
import { PrismaService } from 'src/prisma/prisma.service';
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

/** The payment services wired the way PaymentModule wires them. */
export function createPaymentService(
  prisma: PrismaService,
  mail: MailService,
  invoices: InvoiceService,
  events: EventEmitter2,
): PaymentService {
  const checkout = new PaymentCheckoutService(prisma);
  const receipts = new PaymentReceiptService(prisma, events, invoices, mail);
  const activation = new SubscriptionActivationService(
    checkout,
    prisma,
    receipts,
  );
  const settlement = new PaymentSettlementService(
    prisma,
    receipts,
    activation,
    events,
    mail,
  );
  const recurring = new RecurringSettlementService(prisma, events);
  return new PaymentService(
    prisma,
    checkout,
    receipts,
    settlement,
    new PendingPaymentService(prisma),
    new BankTransferService(prisma, checkout, invoices, mail, settlement),
    new RenewalAgreementService(prisma),
    new SubscriptionEventService(prisma, settlement, recurring),
  );
}
