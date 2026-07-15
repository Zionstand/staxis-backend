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
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { OndemandService } from './ondemand.service';
import { CreateServiceRequestDto } from './dto/create-service-request.dto';
import { CreateOrderDto, PayOrderDto } from './dto/order.dto';

// Public + authenticated client surface for On-Demand services. No SubscriptionGuard
// here — On-Demand is explicitly for lapsed/guest users, so it must never be gated.
@Controller('services')
export class OndemandController {
  constructor(private readonly ondemand: OndemandService) {}

  // ─── Public ────────────────────────────────────────────────────────────────

  /** The rate card — categories with their active fixed-price tasks. */
  @Get('catalogue')
  getCatalogue() {
    return this.ondemand.getCatalogue();
  }

  /** Guest (unauthenticated) service request. Contact fields identify the lead. */
  @Post('requests')
  @HttpCode(HttpStatus.CREATED)
  createGuestRequest(@Body() dto: CreateServiceRequestDto) {
    return this.ondemand.createRequest(dto, undefined);
  }

  /** Guest views their request via the emailed magic link. */
  @Get('requests/track/:token')
  trackByToken(@Param('token') token: string) {
    return this.ondemand.getByToken(token);
  }

  /** Guest approves the quote via the magic link. */
  @Post('requests/track/:token/approve')
  @HttpCode(HttpStatus.OK)
  approveByToken(@Param('token') token: string) {
    return this.ondemand.approveByToken(token);
  }

  // ─── Authenticated client ──────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard)
  @Post('requests/mine')
  @HttpCode(HttpStatus.CREATED)
  createMyRequest(@Req() req: any, @Body() dto: CreateServiceRequestDto) {
    return this.ondemand.createRequest(dto, { userId: req.user.id });
  }

  @UseGuards(JwtAuthGuard)
  @Get('requests')
  getMyRequests(@Req() req: any) {
    return this.ondemand.getMyRequests(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('requests/:id')
  getMyRequest(@Req() req: any, @Param('id') id: string) {
    return this.ondemand.getMyRequest(req.user.id, id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('requests/:id/approve')
  @HttpCode(HttpStatus.OK)
  approveMyRequest(@Req() req: any, @Param('id') id: string) {
    return this.ondemand.approveForUser(req.user.id, id);
  }

  // ─── Orders (direct purchase) ──────────────────────────────────────────────

  @UseGuards(JwtAuthGuard)
  @Post('orders')
  @HttpCode(HttpStatus.CREATED)
  createOrder(@Req() req: any, @Body() dto: CreateOrderDto) {
    return this.ondemand.createOrder(dto, { userId: req.user.id });
  }

  @UseGuards(JwtAuthGuard)
  @Get('orders')
  getMyOrders(@Req() req: any) {
    return this.ondemand.getMyOrders(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('orders/:id')
  getMyOrder(@Req() req: any, @Param('id') id: string) {
    return this.ondemand.getMyOrder(req.user.id, id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('orders/:id/pay')
  @HttpCode(HttpStatus.OK)
  payOrder(@Req() req: any, @Param('id') id: string, @Body() dto: PayOrderDto) {
    return this.ondemand.payOrder(req.user.id, id, dto.reference);
  }
}
