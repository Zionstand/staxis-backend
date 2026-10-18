import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ServiceOrderStatus,
  ServiceRequestStatus,
} from 'generated/prisma/enums';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { RequirePosition } from 'src/decorators/require-position.decorator';
import { OndemandService } from './ondemand.service';
import { ScopeServiceRequestDto } from './dto/scope-service-request.dto';
import { TransitionServiceRequestDto } from './dto/transition-service-request.dto';
import { CreateCategoryDto, UpdateCategoryDto } from './dto/category.dto';
import { CreateTaskDto, UpdateTaskDto } from './dto/task.dto';
import { TransitionOrderDto } from './dto/order.dto';

// Staff management of On-Demand requests: review, quote, and move through the
// lifecycle. Any admin position may handle service requests.
@UseGuards(JwtAuthGuard, PositionGuard)
@RequirePosition('SUPER_ADMIN', 'ADMIN', 'MODERATOR')
@Controller('admin/services')
export class AdminOndemandController {
  constructor(private readonly ondemand: OndemandService) {}

  /**
   * Sidebar badge counts: quotes and orders with staff owing the next move.
   * Declared before the `requests`/`orders` routes so it reads as the cheap,
   * frequently-polled endpoint it is.
   */
  @Get('attention')
  attention() {
    return this.ondemand.adminAttentionCounts();
  }

  @Get('requests')
  list(@Query('status') status?: ServiceRequestStatus) {
    return this.ondemand.adminList(status);
  }

  @Get('requests/:id')
  get(@Param('id') id: string) {
    return this.ondemand.adminGet(id);
  }

  /** Attach a priced quote — moves the request to QUOTED. */
  @Patch('requests/:id/scope')
  scope(
    @Param('id') id: string,
    @Body() dto: ScopeServiceRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ondemand.scope(id, dto, req.user.id);
  }

  /** Advance the request to the next lifecycle state. */
  @Patch('requests/:id/status')
  transition(
    @Param('id') id: string,
    @Body() dto: TransitionServiceRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ondemand.transition(id, dto.status, req.user.id, dto.note);
  }

  // ─── Catalogue management ──────────────────────────────────────────────────

  /** Full catalogue including inactive items. */
  @Get('catalogue')
  catalogue() {
    return this.ondemand.getFullCatalogue();
  }

  @Post('categories')
  createCategory(@Body() dto: CreateCategoryDto) {
    return this.ondemand.createCategory(dto);
  }

  @Patch('categories/:id')
  updateCategory(@Param('id') id: string, @Body() dto: UpdateCategoryDto) {
    return this.ondemand.updateCategory(id, dto);
  }

  @Delete('categories/:id')
  deleteCategory(@Param('id') id: string) {
    return this.ondemand.deleteCategory(id);
  }

  @Post('tasks')
  createTask(@Body() dto: CreateTaskDto) {
    return this.ondemand.createTask(dto);
  }

  @Patch('tasks/:id')
  updateTask(@Param('id') id: string, @Body() dto: UpdateTaskDto) {
    return this.ondemand.updateTask(id, dto);
  }

  @Delete('tasks/:id')
  deleteTask(@Param('id') id: string) {
    return this.ondemand.deleteTask(id);
  }

  // ─── Orders (fulfilment) ───────────────────────────────────────────────────

  @Get('orders')
  listOrders(@Query('status') status?: ServiceOrderStatus) {
    return this.ondemand.adminListOrders(status);
  }

  @Get('orders/:id')
  getOrder(@Param('id') id: string) {
    return this.ondemand.adminGetOrder(id);
  }

  @Patch('orders/:id/status')
  transitionOrder(
    @Param('id') id: string,
    @Body() dto: TransitionOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ondemand.orderTransition(id, dto.status, req.user.id);
  }
}
