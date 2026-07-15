import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import slugify from 'slugify';
import { PrismaService } from 'src/prisma/prisma.service';
import { ServiceOrderStatus, ServiceRequestStatus } from 'generated/prisma/enums';
import { CreateServiceRequestDto } from './dto/create-service-request.dto';
import { ScopeServiceRequestDto } from './dto/scope-service-request.dto';
import { CreateCategoryDto, UpdateCategoryDto } from './dto/category.dto';
import { CreateTaskDto, UpdateTaskDto } from './dto/task.dto';
import { CreateOrderDto } from './dto/order.dto';

const orderInclude = {
  items: { orderBy: { createdAt: 'asc' as const } },
  events: { orderBy: { createdAt: 'asc' as const } },
  company: { select: { id: true, name: true } },
  user: { select: { id: true, firstName: true, lastName: true, email: true } },
};

// Fulfilment flow for a paid order (payment drives PENDING_PAYMENT → PAID).
const ORDER_FLOW: Record<ServiceOrderStatus, ServiceOrderStatus[]> = {
  PENDING_PAYMENT: ['CANCELLED'],
  PAID: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['DELIVERED', 'CANCELLED'],
  DELIVERED: ['CLOSED'],
  CLOSED: [],
  CANCELLED: [],
};

type Requester = { userId: string } | undefined;

// Allowed lifecycle transitions. QUOTED is reached via scope(); APPROVED via
// approve(); PAID via payment (a later slice). Everything else is admin-driven.
const FLOW: Record<ServiceRequestStatus, ServiceRequestStatus[]> = {
  REQUESTED: ['SCOPING', 'QUOTED', 'DECLINED', 'CANCELLED'],
  SCOPING: ['QUOTED', 'DECLINED', 'CANCELLED'],
  QUOTED: ['APPROVED', 'SCOPING', 'DECLINED', 'CANCELLED'],
  APPROVED: ['INVOICED', 'CANCELLED'],
  INVOICED: ['PAID', 'CANCELLED'],
  PAID: ['IN_PROGRESS'],
  IN_PROGRESS: ['DELIVERED'],
  DELIVERED: ['CLOSED'],
  CLOSED: [],
  DECLINED: [],
  CANCELLED: [],
};

const requestInclude = {
  items: { orderBy: { createdAt: 'asc' as const } },
  events: { orderBy: { createdAt: 'asc' as const } },
  company: { select: { id: true, name: true } },
  user: { select: { id: true, firstName: true, lastName: true, email: true } },
};

@Injectable()
export class OndemandService {
  constructor(private prisma: PrismaService) {}

  // ─── Catalogue ─────────────────────────────────────────────────────────────

  getCatalogue() {
    return this.prisma.serviceCategory.findMany({
      where: { isActive: true },
      orderBy: { order: 'asc' },
      include: {
        tasks: {
          where: { isActive: true },
          orderBy: { order: 'asc' },
        },
      },
    });
  }

  // ─── Requests (create) ─────────────────────────────────────────────────────

  async createRequest(dto: CreateServiceRequestDto, requester: Requester) {
    let companyId: string | null = null;
    const userId = requester?.userId ?? null;

    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { companyId: true },
      });
      companyId = user?.companyId ?? null;
    } else if (!dto.guestEmail) {
      // Guests must leave a way to reach them with the quote.
      throw new BadRequestException('An email address is required to request a service.');
    }

    // Snapshot any picked fixed-price tasks as a starting point for the quote.
    const items = dto.taskIds?.length
      ? await this.prisma.serviceTask.findMany({
          where: { id: { in: dto.taskIds }, isActive: true },
        })
      : [];

    return this.prisma.serviceRequest.create({
      data: {
        summary: dto.summary,
        details: dto.details,
        afterHours: dto.afterHours ?? false,
        userId,
        companyId,
        guestName: userId ? null : dto.guestName,
        guestEmail: userId ? null : dto.guestEmail,
        guestPhone: userId ? null : dto.guestPhone,
        guestCompany: userId ? null : dto.guestCompany,
        items: {
          create: items.map((t) => ({
            taskId: t.id,
            name: t.name,
            unitPrice: t.fixedPrice ?? 0,
            quantity: 1,
            lineTotal: t.fixedPrice ?? 0,
          })),
        },
        events: { create: { status: ServiceRequestStatus.REQUESTED, actorId: userId } },
      },
      include: requestInclude,
    });
  }

  // ─── Requests (client reads) ───────────────────────────────────────────────

  async getMyRequests(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    return this.prisma.serviceRequest.findMany({
      where: {
        OR: [{ userId }, ...(user?.companyId ? [{ companyId: user.companyId }] : [])],
      },
      orderBy: { createdAt: 'desc' },
      include: requestInclude,
    });
  }

  async getMyRequest(userId: string, id: string) {
    const request = await this.prisma.serviceRequest.findUnique({
      where: { id },
      include: requestInclude,
    });
    if (!request) throw new NotFoundException('Request not found');

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    const owns =
      request.userId === userId ||
      (!!request.companyId && request.companyId === user?.companyId);
    if (!owns) throw new ForbiddenException('Not your request');
    return request;
  }

  getByToken(token: string) {
    return this.prisma.serviceRequest
      .findUniqueOrThrow({ where: { publicToken: token }, include: requestInclude })
      .catch(() => {
        throw new NotFoundException('Request not found');
      });
  }

  // ─── Approval ──────────────────────────────────────────────────────────────

  async approveByToken(token: string) {
    const request = await this.prisma.serviceRequest.findUnique({
      where: { publicToken: token },
    });
    if (!request) throw new NotFoundException('Request not found');
    return this.approve(request.id, request.userId ?? null);
  }

  async approveForUser(userId: string, id: string) {
    const request = await this.getMyRequest(userId, id);
    return this.approve(request.id, userId);
  }

  private async approve(id: string, actorId: string | null) {
    const request = await this.prisma.serviceRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundException('Request not found');
    if (request.status !== ServiceRequestStatus.QUOTED) {
      throw new BadRequestException('This request has no quote to approve yet.');
    }
    // TODO(next slice): provision a Company/User for guest requesters here so the
    // invoice has an account to bill, then issue the invoice + Paystack payment.
    return this.prisma.serviceRequest.update({
      where: { id },
      data: {
        status: ServiceRequestStatus.APPROVED,
        approvedAt: new Date(),
        events: { create: { status: ServiceRequestStatus.APPROVED, actorId } },
      },
      include: requestInclude,
    });
  }

  // ─── Admin ─────────────────────────────────────────────────────────────────

  adminList(status?: ServiceRequestStatus) {
    return this.prisma.serviceRequest.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      include: requestInclude,
    });
  }

  async adminGet(id: string) {
    const request = await this.prisma.serviceRequest.findUnique({
      where: { id },
      include: requestInclude,
    });
    if (!request) throw new NotFoundException('Request not found');
    return request;
  }

  async scope(id: string, dto: ScopeServiceRequestDto, actorId: string) {
    const request = await this.prisma.serviceRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundException('Request not found');
    if (!dto.items.length) {
      throw new BadRequestException('Add at least one line item to send a quote.');
    }

    const items = dto.items.map((it) => {
      const quantity = it.quantity ?? 1;
      return {
        taskId: it.taskId ?? null,
        name: it.name,
        unitPrice: it.unitPrice,
        quantity,
        lineTotal: Math.round(it.unitPrice * quantity),
      };
    });
    const quotedAmount = items.reduce((sum, it) => sum + it.lineTotal, 0);

    // Replace any prior draft items with the confirmed quote (frozen snapshot).
    await this.prisma.serviceRequestItem.deleteMany({ where: { requestId: id } });

    return this.prisma.serviceRequest.update({
      where: { id },
      data: {
        scopeNotes: dto.scopeNotes,
        pricingBasis: dto.pricingBasis,
        estimatedHours: dto.estimatedHours,
        quotedAmount,
        quotedAt: new Date(),
        status: ServiceRequestStatus.QUOTED,
        items: { create: items },
        events: { create: { status: ServiceRequestStatus.QUOTED, actorId } },
      },
      include: requestInclude,
    });
  }

  async transition(
    id: string,
    to: ServiceRequestStatus,
    actorId: string,
    note?: string,
  ) {
    const request = await this.prisma.serviceRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundException('Request not found');

    if (!FLOW[request.status].includes(to)) {
      throw new BadRequestException(
        `Cannot move a ${request.status} request to ${to}.`,
      );
    }

    // TODO(next slice): on INVOICED create the Invoice (status SENT, kind
    // "on_demand"); on PAID reconcile the Paystack payment. Handled by the
    // payment flow, not this admin transition.
    const data: Record<string, unknown> = {
      status: to,
      events: { create: { status: to, actorId, note } },
    };
    if (to === ServiceRequestStatus.DELIVERED) data.deliveredAt = new Date();

    return this.prisma.serviceRequest.update({
      where: { id },
      data,
      include: requestInclude,
    });
  }

  // ─── Catalogue management (admin) ───────────────────────────────────────────

  /** Full catalogue including inactive items — for the admin manager. */
  getFullCatalogue() {
    return this.prisma.serviceCategory.findMany({
      orderBy: { order: 'asc' },
      include: { tasks: { orderBy: { order: 'asc' } } },
    });
  }

  private async uniqueSlug(name: string): Promise<string> {
    const base = slugify(name, { lower: true, strict: true }) || 'category';
    let slug = base;
    let i = 2;
    // Slugs are stable identifiers; only disambiguate on creation collisions.
    while (await this.prisma.serviceCategory.findUnique({ where: { slug } })) {
      slug = `${base}-${i++}`;
    }
    return slug;
  }

  async createCategory(dto: CreateCategoryDto) {
    return this.prisma.serviceCategory.create({
      data: {
        name: dto.name,
        slug: await this.uniqueSlug(dto.name),
        description: dto.description,
        hourlyRate: dto.hourlyRate,
        order: dto.order ?? 0,
        isActive: dto.isActive ?? true,
      },
      include: { tasks: { orderBy: { order: 'asc' } } },
    });
  }

  async updateCategory(id: string, dto: UpdateCategoryDto) {
    const exists = await this.prisma.serviceCategory.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Category not found');
    // Slug intentionally left stable across renames.
    return this.prisma.serviceCategory.update({
      where: { id },
      data: { ...dto },
      include: { tasks: { orderBy: { order: 'asc' } } },
    });
  }

  async deleteCategory(id: string) {
    const exists = await this.prisma.serviceCategory.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Category not found');
    // Tasks cascade with the category (schema onDelete: Cascade).
    await this.prisma.serviceCategory.delete({ where: { id } });
    return { deleted: true };
  }

  async createTask(dto: CreateTaskDto) {
    const category = await this.prisma.serviceCategory.findUnique({
      where: { id: dto.categoryId },
    });
    if (!category) throw new NotFoundException('Category not found');
    return this.prisma.serviceTask.create({
      data: {
        categoryId: dto.categoryId,
        name: dto.name,
        description: dto.description,
        pricingType: dto.pricingType ?? 'FIXED',
        fixedPrice: dto.fixedPrice,
        unit: dto.unit,
        order: dto.order ?? 0,
        isActive: dto.isActive ?? true,
      },
    });
  }

  async updateTask(id: string, dto: UpdateTaskDto) {
    const exists = await this.prisma.serviceTask.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Service not found');
    return this.prisma.serviceTask.update({ where: { id }, data: { ...dto } });
  }

  async deleteTask(id: string) {
    const exists = await this.prisma.serviceTask.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Service not found');
    await this.prisma.serviceTask.delete({ where: { id } });
    return { deleted: true };
  }

  // ─── Storefront orders (direct purchase) ────────────────────────────────────

  /** Create an order from a cart. Prices are taken from the catalogue server-side
   *  (never trusted from the client) and frozen onto the order. */
  async createOrder(dto: CreateOrderDto, requester: Requester) {
    const taskIds = dto.items.map((i) => i.taskId);
    const tasks = await this.prisma.serviceTask.findMany({
      where: { id: { in: taskIds }, isActive: true, pricingType: 'FIXED' },
    });
    const byId = new Map(tasks.map((t) => [t.id, t]));

    const items = dto.items.map((i) => {
      const task = byId.get(i.taskId);
      if (!task || task.fixedPrice == null) {
        throw new BadRequestException(
          'One of the selected services is unavailable or not fixed-price.',
        );
      }
      const quantity = i.quantity ?? 1;
      return {
        taskId: task.id,
        name: task.name,
        unitPrice: task.fixedPrice,
        quantity,
        lineTotal: Math.round(task.fixedPrice * quantity),
      };
    });
    const total = items.reduce((sum, it) => sum + it.lineTotal, 0);
    if (total <= 0) throw new BadRequestException('Your cart is empty.');

    let companyId: string | null = null;
    const userId = requester?.userId ?? null;
    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { companyId: true },
      });
      companyId = user?.companyId ?? null;
    }

    return this.prisma.serviceOrder.create({
      data: {
        userId,
        companyId,
        total,
        items: { create: items },
        events: { create: { status: ServiceOrderStatus.PENDING_PAYMENT, actorId: userId } },
      },
      include: orderInclude,
    });
  }

  async getMyOrders(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    return this.prisma.serviceOrder.findMany({
      where: {
        OR: [{ userId }, ...(user?.companyId ? [{ companyId: user.companyId }] : [])],
      },
      orderBy: { createdAt: 'desc' },
      include: orderInclude,
    });
  }

  async getMyOrder(userId: string, id: string) {
    const order = await this.prisma.serviceOrder.findUnique({
      where: { id },
      include: orderInclude,
    });
    if (!order) throw new NotFoundException('Order not found');
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    const owns =
      order.userId === userId ||
      (!!order.companyId && order.companyId === user?.companyId);
    if (!owns) throw new ForbiddenException('Not your order');
    return order;
  }

  /** Verify a Paystack payment and mark the order paid. Amount is checked against
   *  the server-computed total so the client can't underpay. */
  async payOrder(userId: string, id: string, reference: string) {
    const order = await this.getMyOrder(userId, id);
    if (order.status === ServiceOrderStatus.PAID) return order; // idempotent
    if (order.status !== ServiceOrderStatus.PENDING_PAYMENT) {
      throw new BadRequestException('This order can no longer be paid.');
    }

    const res = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
          'Content-Type': 'application/json',
        },
      },
    );
    const body = (await res.json()) as any;
    if (!res.ok || !body?.status || body?.data?.status !== 'success') {
      throw new BadRequestException(body?.message ?? 'Payment was not successful.');
    }
    if (body.data.amount !== Math.round(order.total * 100)) {
      throw new BadRequestException('Payment amount did not match the order total.');
    }

    const [updated] = await this.prisma.$transaction([
      this.prisma.serviceOrder.update({
        where: { id },
        data: {
          status: ServiceOrderStatus.PAID,
          paystackRef: reference,
          paidAt: new Date(),
          events: { create: { status: ServiceOrderStatus.PAID, actorId: userId } },
        },
        include: orderInclude,
      }),
      ...(order.companyId
        ? [
            this.prisma.transaction.create({
              data: {
                amount: order.total,
                description: `On-Demand: ${order.items.map((i) => i.name).join(', ')}`,
                type: 'one_time',
                paystackRef: reference,
                companyId: order.companyId,
              },
            }),
          ]
        : []),
    ]);
    return updated;
  }

  // Admin
  adminListOrders(status?: ServiceOrderStatus) {
    return this.prisma.serviceOrder.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      include: orderInclude,
    });
  }

  async adminGetOrder(id: string) {
    const order = await this.prisma.serviceOrder.findUnique({
      where: { id },
      include: orderInclude,
    });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  async orderTransition(id: string, to: ServiceOrderStatus, actorId: string) {
    const order = await this.prisma.serviceOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Order not found');
    if (!ORDER_FLOW[order.status].includes(to)) {
      throw new BadRequestException(`Cannot move a ${order.status} order to ${to}.`);
    }
    return this.prisma.serviceOrder.update({
      where: { id },
      data: { status: to, events: { create: { status: to, actorId } } },
      include: orderInclude,
    });
  }
}
