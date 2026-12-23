import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from 'src/decorators/public.decorator';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PaymentRateLimitGuard } from 'src/paystack/payment-rate-limit.guard';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { OndemandService } from './ondemand.service';
import { CreateServiceRequestDto } from './dto/create-service-request.dto';
import { CreateOrderDto, PayOrderDto } from './dto/order.dto';

@SkipSubscriptionCheck()
@Controller('services')
export class OndemandController {
  constructor(private readonly ondemand: OndemandService) {}

  // ─── Public ────────────────────────────────────────────────────────────────

  /** The rate card — categories with their active fixed-price tasks. */
  @Public()
  @Get('catalogue')
  getCatalogue() {
    return this.ondemand.getCatalogue();
  }

  /** Guest (unauthenticated) service request. Contact fields identify the lead. */
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('requests')
  @HttpCode(HttpStatus.CREATED)
  createGuestRequest(@Body() dto: CreateServiceRequestDto) {
    return this.ondemand.createRequest(dto, undefined);
  }

  /** Guest views their request via the emailed magic link. */
  @Public()
  @Get('requests/track/:token')
  trackByToken(@Param('token') token: string) {
    return this.ondemand.getByTokenPublic(token);
  }

  /** Guest approves the quote via the magic link. */
  @Public()
  @Post('requests/track/:token/approve')
  @HttpCode(HttpStatus.OK)
  approveByToken(@Param('token') token: string) {
    return this.ondemand.approveByToken(token);
  }

  /** Guest settles the invoice raised against their approved quote. */
  @Public()
  @Post('requests/track/:token/pay')
  @UseGuards(PaymentRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  payRequestByToken(@Param('token') token: string, @Body() dto: PayOrderDto) {
    return this.ondemand.payRequestByToken(token, dto.reference);
  }

  @Public()
  @Post('requests/track/:token/initialize')
  @UseGuards(PaymentRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  initializeRequestByToken(@Param('token') token: string) {
    return this.ondemand.initializeRequestByToken(token);
  }

  /** Guest buys fixed-price services without an account. */
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('orders/guest')
  @HttpCode(HttpStatus.CREATED)
  createGuestOrder(@Body() dto: CreateOrderDto) {
    return this.ondemand.createOrder(dto, undefined);
  }

  /** Guest views their order via the emailed magic link. */
  @Public()
  @Get('orders/track/:token')
  trackOrderByToken(@Param('token') token: string) {
    return this.ondemand.getOrderByTokenPublic(token);
  }

  /** Guest pays for their order via the magic link. */
  @Public()
  @Post('orders/track/:token/pay')
  @UseGuards(PaymentRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  payGuestOrder(@Param('token') token: string, @Body() dto: PayOrderDto) {
    return this.ondemand.payOrderByToken(token, dto.reference);
  }

  @Public()
  @Post('orders/track/:token/initialize')
  @UseGuards(PaymentRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  initializeOrderByToken(@Param('token') token: string) {
    return this.ondemand.initializeOrderByToken(token);
  }

  // ─── Authenticated client ──────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard)
  @Post('requests/mine')
  @HttpCode(HttpStatus.CREATED)
  createMyRequest(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateServiceRequestDto,
  ) {
    return this.ondemand.createRequest(dto, { userId: req.user.id });
  }

  /** Sidebar badge counts: quotes to approve and orders/invoices to pay. */
  @UseGuards(JwtAuthGuard)
  @Get('attention')
  myAttention(@Req() req: AuthenticatedRequest) {
    return this.ondemand.myAttentionCounts(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('requests')
  getMyRequests(@Req() req: AuthenticatedRequest) {
    return this.ondemand.getMyRequests(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('requests/:id')
  getMyRequest(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.ondemand.getMyRequest(req.user.id, id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('requests/:id/approve')
  @HttpCode(HttpStatus.OK)
  approveMyRequest(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.ondemand.approveForUser(req.user.id, id);
  }

  @UseGuards(JwtAuthGuard, PaymentRateLimitGuard)
  @Post('requests/:id/pay')
  @HttpCode(HttpStatus.OK)
  payMyRequest(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: PayOrderDto,
  ) {
    return this.ondemand.payRequest(req.user.id, id, dto.reference);
  }

  @UseGuards(JwtAuthGuard, PaymentRateLimitGuard)
  @Post('requests/:id/initialize')
  @HttpCode(HttpStatus.OK)
  initializeMyRequest(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.ondemand.initializeRequest(req.user.id, id);
  }

  // ─── Orders (direct purchase) ──────────────────────────────────────────────

  @UseGuards(JwtAuthGuard)
  @Post('orders')
  @HttpCode(HttpStatus.CREATED)
  createOrder(@Req() req: AuthenticatedRequest, @Body() dto: CreateOrderDto) {
    return this.ondemand.createOrder(dto, { userId: req.user.id });
  }

  @UseGuards(JwtAuthGuard)
  @Get('orders')
  getMyOrders(@Req() req: AuthenticatedRequest) {
    return this.ondemand.getMyOrders(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('orders/:id')
  getMyOrder(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.ondemand.getMyOrder(req.user.id, id);
  }

  @UseGuards(JwtAuthGuard, PaymentRateLimitGuard)
  @Post('orders/:id/pay')
  @HttpCode(HttpStatus.OK)
  payOrder(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: PayOrderDto,
  ) {
    return this.ondemand.payOrder(req.user.id, id, dto.reference);
  }

  @UseGuards(JwtAuthGuard, PaymentRateLimitGuard)
  @Post('orders/:id/initialize')
  @HttpCode(HttpStatus.OK)
  initializeMyOrder(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.ondemand.initializeOrder(req.user.id, id);
  }
}
