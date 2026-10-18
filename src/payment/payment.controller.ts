import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { PaymentService } from './payment.service';
import { VerifyPaymentDto } from './dto/verify-payment.dto';
import { InitializePaymentDto } from './dto/initialize-payment.dto';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { ResolvePaymentDto } from 'src/payment/dto/resolve-payment.dto';
import { AdminGuard } from 'src/guards/admin.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { RequirePosition } from 'src/decorators/require-position.decorator';
import { ReconcilePaymentDto } from './dto/reconcile-payment.dto';
import { PaymentRateLimitGuard } from 'src/paystack/payment-rate-limit.guard';

@UseGuards(JwtAuthGuard, PaymentRateLimitGuard)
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

  @Post('reconcile')
  @SkipSubscriptionCheck()
  reconcilePayment(
    @Req() req: { user: { id: string } },
    @Body() dto: ReconcilePaymentDto,
  ) {
    return this.paymentService.reconcileOwnedReference(
      req.user.id,
      dto.reference,
    );
  }

  @Get('renewal')
  @SkipSubscriptionCheck()
  getRenewalAgreements(@Req() req: { user: { id: string } }) {
    return this.paymentService.getRenewalAgreements(req.user.id);
  }

  @Post('renewal/:id/cancel')
  @SkipSubscriptionCheck()
  cancelRenewal(@Req() req: { user: { id: string } }, @Param('id') id: string) {
    return this.paymentService.cancelRenewal(req.user.id, id);
  }

  @Get('pending')
  @SkipSubscriptionCheck()
  getPendingPayments(@Req() req: { user: { id: string } }) {
    return this.paymentService.getPendingPayments(req.user.id);
  }

  @Get('pending/:reference')
  @SkipSubscriptionCheck()
  getPendingPayment(
    @Req() req: { user: { id: string } },
    @Param('reference') reference: string,
  ) {
    return this.paymentService.getPendingPayment(req.user.id, reference);
  }

  @Delete('pending/:reference')
  @SkipSubscriptionCheck()
  hidePendingPayment(
    @Req() req: { user: { id: string } },
    @Param('reference') reference: string,
  ) {
    return this.paymentService.hidePendingPayment(req.user.id, reference);
  }

  @Patch('admin/pending/:reference/resolve')
  @SkipSubscriptionCheck()
  @UseGuards(AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  resolvePendingPayment(
    @Req() req: { user: { id: string } },
    @Param('reference') reference: string,
    @Body() dto: ResolvePaymentDto,
  ) {
    return this.paymentService.resolvePendingPayment(
      req.user.id,
      reference,
      dto,
    );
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
