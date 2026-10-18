import {
  Controller,
  Headers,
  HttpCode,
  Post,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from 'src/decorators/public.decorator';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { PaystackWebhookService } from './paystack-webhook.service';

@Public()
@SkipSubscriptionCheck()
@Controller('payment/webhook')
export class PaystackWebhookController {
  constructor(private readonly webhook: PaystackWebhookService) {}
  @Post()
  @HttpCode(200)
  receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-paystack-signature') signature?: string,
  ) {
    return this.webhook.accept(req.rawBody, signature);
  }
}
