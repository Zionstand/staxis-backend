import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TicketService } from './ticket.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { SubscriptionGuard } from 'src/guards/subscription.guard';
import {
  CreateTicketDto,
  ReplyTicketDto,
  UpdateTicketStatusDto,
} from './dto/ticket.dto';
import { TicketStatus } from 'generated/prisma/enums';

// Order matters: JwtAuthGuard runs first and populates req.user, then
// SubscriptionGuard reads it to gate writes (create/reply) behind a paid or
// active-trial subscription. Reads and admin routes are allowed through by the
// guard itself.
@UseGuards(JwtAuthGuard, SubscriptionGuard)
@Controller('tickets')
export class TicketController {
  constructor(private ticketService: TicketService) {}

  // ─── Subscriber ──────────────────────────────────────────────────────────

  @Post()
  @HttpCode(HttpStatus.CREATED)
  createTicket(@Req() req: any, @Body() dto: CreateTicketDto) {
    return this.ticketService.createTicket(req.user.id, dto);
  }

  @Get('my')
  getMyTickets(
    @Req() req: any,
    @Query('status') status?: TicketStatus,
    @Query('search') search?: string,
  ) {
    return this.ticketService.getUserTickets(req.user.id, status, search);
  }

  @Get('my/:id')
  getMyTicketDetail(@Req() req: any, @Param('id') id: string) {
    return this.ticketService.getUserTicketDetail(req.user.id, id);
  }

  @Post('my/:id/reply')
  @HttpCode(HttpStatus.CREATED)
  replyToTicket(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: ReplyTicketDto,
  ) {
    return this.ticketService.replyToTicket(req.user.id, id, dto);
  }

  @Get('my/open-count')
  getOpenCount(@Req() req: any) {
    return this.ticketService.getUserOpenTicketsCount(req.user.id);
  }

  // ─── Admin ────────────────────────────────────────────────────────────────

  @Get('admin/stats')
  getAdminStats() {
    return this.ticketService.getAdminStats();
  }

  @Get('admin')
  getAdminTickets(
    @Query('status') status?: TicketStatus,
    @Query('priority') priority?: string,
    @Query('search') search?: string,
  ) {
    return this.ticketService.getAdminTickets(status, priority, search);
  }

  @Get('admin/:id')
  getAdminTicketDetail(@Param('id') id: string) {
    return this.ticketService.getAdminTicketDetail(id);
  }

  @Post('admin/:id/reply')
  @HttpCode(HttpStatus.CREATED)
  adminReply(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: ReplyTicketDto,
  ) {
    return this.ticketService.adminReply(req.user.id, id, dto);
  }

  @Patch('admin/:id/status')
  updateStatus(@Param('id') id: string, @Body() dto: UpdateTicketStatusDto) {
    return this.ticketService.updateTicketStatus(id, dto);
  }
}
