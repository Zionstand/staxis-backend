import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { AdminGuard } from 'src/guards/admin.guard';
import { RequirePosition } from 'src/decorators/require-position.decorator';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import { ResolvePaymentDto } from 'src/payment/dto/resolve-payment.dto';
import { PaymentLedgerQuery } from './payment-admin.dto';
import {
  CancelBankTransferDto,
  ConfirmBankTransferDto,
} from 'src/payment/dto/bank-transfer.dto';
import { PaymentAdminService } from './payment-admin.service';

@UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
@RequirePosition('SUPER_ADMIN', 'ADMIN')
@SkipSubscriptionCheck()
@Controller('payment/admin/payments')
export class PaymentAdminController {
  constructor(private readonly payments: PaymentAdminService) {}
  @Get()
  list(@Query() query: PaymentLedgerQuery) {
    return this.payments.list(query);
  }
  @Post(':reference/recheck')
  recheck(
    @Req() req: AuthenticatedRequest,
    @Param('reference') reference: string,
  ) {
    return this.payments.recheck(req.user.id, reference);
  }
  @Patch(':reference/resolve')
  resolve(
    @Req() req: AuthenticatedRequest,
    @Param('reference') reference: string,
    @Body() dto: ResolvePaymentDto,
  ) {
    return this.payments.resolve(req.user.id, reference, dto);
  }
  /** Record that a client's bank transfer arrived, activating their plans. */
  @Post(':reference/confirm-transfer')
  confirmTransfer(
    @Req() req: AuthenticatedRequest,
    @Param('reference') reference: string,
    @Body() dto: ConfirmBankTransferDto,
  ) {
    return this.payments.confirmTransfer(req.user.id, reference, dto);
  }
  @Post(':reference/cancel-transfer')
  cancelTransfer(
    @Req() req: AuthenticatedRequest,
    @Param('reference') reference: string,
    @Body() dto: CancelBankTransferDto,
  ) {
    return this.payments.cancelTransfer(req.user.id, reference, dto);
  }
}
