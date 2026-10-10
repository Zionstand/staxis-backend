import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { VerifyPaymentDto } from './dto/verify-payment.dto';
import { InitializePaymentDto } from './dto/initialize-payment.dto';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';

@UseGuards(JwtAuthGuard)
@Controller('payment')
export class PaymentController {
  constructor(private paymentService: PaymentService) {}

  @Post('initialize')
  @SkipSubscriptionCheck()
  initializePayment(
    @Req() req: { user: { id: string } },
    @Body() dto: InitializePaymentDto,
  ) {
    return this.paymentService.initializePayment(req.user.id, dto);
  }

  @Post('verify')
  @SkipSubscriptionCheck()
  verifyPayment(
    @Req() req: { user: { id: string } },
    @Body() dto: VerifyPaymentDto,
  ) {
    return this.paymentService.verifyPayment(req.user.id, dto);
  }

  /**
   * Everything the marketing checkout modal needs to decide what to show a
   * logged-in visitor: whether they can pay at all (payment requires a company),
   * and what they already hold so the modal can frame the purchase as an
   * addition or an upgrade rather than a fresh subscription.
   *
   * Deliberately not folded into /user/me — that response is consumed by several
   * screens and does not need plan pricing attached to it.
   */
  @Get('checkout-context')
  @SkipSubscriptionCheck()
  getCheckoutContext(@Req() req: { user: { id: string } }) {
    return this.paymentService.getCheckoutContext(req.user.id);
  }
}
