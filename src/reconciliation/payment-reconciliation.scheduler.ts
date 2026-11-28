import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PaymentService } from 'src/payment/payment.service';
import { OndemandService } from 'src/ondemand/ondemand.service';
import { PaystackWebhookService } from './paystack-webhook.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { isWindowTick } from 'src/utils/background-window';

@Injectable()
export class PaymentReconciliationScheduler {
  private readonly logger = new Logger(PaymentReconciliationScheduler.name);
  private running = false;
  constructor(
    private readonly webhook: PaystackWebhookService,
    private readonly payment: PaymentService,
    private readonly ondemand: OndemandService,
    private readonly reconciliation: PaymentReconciliationService,
  ) {}

  // Fires every minute in-process but only queries the database on the shared window clock
  // (see utils/background-window.ts). A webhook runs it straight away, so a payment is settled
  // when Paystack tells us, not at the next window.
  @Cron(CronExpression.EVERY_MINUTE)
  async tick() {
    if (!isWindowTick()) return;
    await this.run();
  }

  async run() {
    if (this.running) return;
    this.running = true;
    try {
      const jobs = [
        () => this.reconciliation.queuePendingChecks(),
        () => this.webhook.processBatch(),
        () => this.payment.retryRenewalCancellations(),
        () => this.payment.retryReceiptDeliveries(),
        () => this.ondemand.retryReceiptDeliveries(),
      ];
      for (const job of jobs) {
        try {
          await job();
        } catch {
          this.logger.warn(
            'A payment recovery batch failed; durable records remain queued for retry',
          );
        }
      }
    } finally {
      this.running = false;
    }
  }
}
