import { Injectable } from '@nestjs/common';
import { InitializePaymentDto } from 'src/payment/dto/initialize-payment.dto';
import { PrismaService } from 'src/prisma/prisma.service';
import { VerifyPaymentDto } from 'src/payment/dto/verify-payment.dto';
import { SubscriptionEventContext } from 'src/paystack/paystack-client';
import { ResolvePaymentDto } from 'src/payment/dto/resolve-payment.dto';
import { RequestBankTransferDto } from 'src/payment/dto/bank-transfer.dto';
import { PaymentCheckoutService } from 'src/payment/payment-checkout.service';
import { PaymentReceiptService } from 'src/payment/payment-receipt.service';
import { PaymentSettlementService } from 'src/payment/payment-settlement.service';
import { PendingPaymentService } from 'src/payment/pending-payment.service';
import { BankTransferService } from 'src/payment/bank-transfer.service';
import { RenewalAgreementService } from 'src/payment/renewal-agreement.service';
import { SubscriptionEventService } from 'src/payment/subscription-event.service';
import { ownedCheckout } from 'src/payment/payment-checkout.util';

/**
 * The payment API used by controllers and reconciliation. Each operation lives
 * in the focused service it delegates to.
 */
@Injectable()
export class PaymentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly checkout: PaymentCheckoutService,
    private readonly receipts: PaymentReceiptService,
    private readonly settlement: PaymentSettlementService,
    private readonly pending: PendingPaymentService,
    private readonly transfers: BankTransferService,
    private readonly renewals: RenewalAgreementService,
    private readonly events: SubscriptionEventService,
  ) {}

  async reconcileOwnedReference(userId: string, reference: string) {
    await ownedCheckout(this.prisma, userId, reference);
    return this.settlement.reconcileReference(reference);
  }

  getRenewalAgreements(userId: string) {
    return this.renewals.getRenewalAgreements(userId);
  }

  cancelRenewal(userId: string, agreementId: string) {
    return this.renewals.cancelRenewal(userId, agreementId);
  }

  retryRenewalCancellations() {
    return this.renewals.retryRenewalCancellations();
  }

  retryReceiptDeliveries() {
    return this.receipts.retryReceiptDeliveries();
  }

  getCheckoutContext(userId: string) {
    return this.checkout.getCheckoutContext(userId);
  }

  initializePayment(userId: string, dto: InitializePaymentDto) {
    return this.checkout.initializePayment(userId, dto);
  }

  getPendingPayments(userId: string) {
    return this.pending.getPendingPayments(userId);
  }

  getPendingPayment(userId: string, reference: string) {
    return this.pending.getPendingPayment(userId, reference);
  }

  hidePendingPayment(userId: string, reference: string) {
    return this.pending.hidePendingPayment(userId, reference);
  }

  resolvePendingPayment(
    actorUserId: string,
    reference: string,
    dto: ResolvePaymentDto,
  ) {
    return this.pending.resolvePendingPayment(actorUserId, reference, dto);
  }

  bankTransferAvailability() {
    return this.transfers.bankTransferAvailability();
  }

  requestBankTransfer(userId: string, dto: RequestBankTransferDto) {
    return this.transfers.requestBankTransfer(userId, dto);
  }

  getBankTransfers(userId: string) {
    return this.transfers.getBankTransfers(userId);
  }

  getProformaPdf(userId: string, reference: string) {
    return this.transfers.getProformaPdf(userId, reference);
  }

  cancelOwnBankTransfer(userId: string, reference: string) {
    return this.transfers.cancelOwnBankTransfer(userId, reference);
  }

  cancelBankTransfer(actorId: string, reference: string, note?: string) {
    return this.transfers.cancelBankTransfer(actorId, reference, note);
  }

  confirmBankTransfer(
    actorId: string,
    reference: string,
    amountReceived: number,
    note: string,
  ) {
    return this.transfers.confirmBankTransfer(
      actorId,
      reference,
      amountReceived,
      note,
    );
  }

  reconcileSubscriptionEvent(event: SubscriptionEventContext) {
    return this.events.reconcileSubscriptionEvent(event);
  }

  verifyPayment(userId: string, dto: VerifyPaymentDto) {
    return this.settlement.verifyPayment(userId, dto);
  }

  reconcileReference(reference: string) {
    return this.settlement.reconcileReference(reference);
  }
}
