import {
  Controller,
  Headers,
  HttpCode,
  Inject,
  Optional,
  Post,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from 'src/decorators/public.decorator';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { PaystackWebhookService } from './paystack-webhook.service';

// The payment recovery job (provided by the module under this token), so this file does not
// pull the whole payment stack into its imports.
export const PAYMENT_RECOVERY = 'PAYMENT_RECOVERY';
interface PaymentRecovery {
  run(): Promise<void>;
}

@Public()
@SkipSubscriptionCheck()
@SkipThrottle()
@Controller('payment/webhook')
export class PaystackWebhookController {
  constructor(
    private readonly webhook: PaystackWebhookService,
    @Optional()
    @Inject(PAYMENT_RECOVERY)
    private readonly recovery?: PaymentRecovery,
  ) {}
  @Post()
  @HttpCode(200)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-paystack-signature') signature?: string,
  ) {
    const result = await this.webhook.accept(req.rawBody, signature);
    // Settle now rather than at the next background window. The stored inbox row is the source
    // of truth, so a failure here only means the next window picks it up.
    if (!(result as { ignored?: boolean } | undefined)?.ignored) {
      void this.recovery?.run().catch(() => undefined);
    }
    return result;
  }
}
