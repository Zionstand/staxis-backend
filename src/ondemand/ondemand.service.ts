import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import slugify from 'slugify';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  InvoiceStatus,
  ServiceOrderStatus,
  ServiceRequestStatus,
} from 'generated/prisma/enums';
import { CreateServiceRequestDto } from './dto/create-service-request.dto';
import { ScopeServiceRequestDto } from './dto/scope-service-request.dto';
import { CreateCategoryDto, UpdateCategoryDto } from './dto/category.dto';
import { CreateTaskDto, UpdateTaskDto } from './dto/task.dto';
import { CreateOrderDto } from './dto/order.dto';
import {
  BilledLine,
  BillingContact,
  OndemandBillingService,
} from './ondemand-billing.service';
import { NotificationService } from 'src/notification/notification.service';
import {
  NotificationType,
  RecipientType,
} from 'src/notification/enums/notification-type.enum';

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

// ─── "Needs attention" state sets ────────────────────────────────────────────
// Which side of the desk the next move sits on. These drive the sidebar badges,
// so a state only counts when someone has to *act* — not merely when work is
// open. SCOPING and IN_PROGRESS mean a human already picked the job up, so they
// are deliberately excluded from the staff counts.

// Staff owe the next move: a new lead to quote, an approved quote to invoice,
// and a settled invoice whose work has not been started.
const ADMIN_ATTENTION_REQUESTS: ServiceRequestStatus[] = [
  ServiceRequestStatus.REQUESTED,
  ServiceRequestStatus.APPROVED,
  ServiceRequestStatus.PAID,
];

// A paid order is unfulfilled until an admin moves it to IN_PROGRESS.
// PENDING_PAYMENT waits on the customer, so it is the customer's badge, not ours.
const ADMIN_ATTENTION_ORDERS: ServiceOrderStatus[] = [ServiceOrderStatus.PAID];

// The customer owes the next move: a quote to approve, an invoice to settle.
const CLIENT_ATTENTION_REQUESTS: ServiceRequestStatus[] = [
  ServiceRequestStatus.QUOTED,
  ServiceRequestStatus.INVOICED,
];

const CLIENT_ATTENTION_ORDERS: ServiceOrderStatus[] = [
  ServiceOrderStatus.PENDING_PAYMENT,
];

@Injectable()
export class OndemandService {
  private readonly logger = new Logger(OndemandService.name);

  constructor(
    private prisma: PrismaService,
    private billing: OndemandBillingService,
    private notifications: NotificationService,
  ) {}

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
      throw new BadRequestException(
        'An email address is required to request a service.',
      );
    }

    // Snapshot any picked fixed-price tasks as a starting point for the quote.
    const items = dto.taskIds?.length
      ? await this.prisma.serviceTask.findMany({
          where: { id: { in: dto.taskIds }, isActive: true },
        })
      : [];

    const request = await this.prisma.serviceRequest.create({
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
        events: {
          create: { status: ServiceRequestStatus.REQUESTED, actorId: userId },
        },
      },
      include: requestInclude,
    });

    // Heads-up to the team that a quote is waiting to be scoped. Best-effort —
    // never let our own notification break the client's submission.
    try {
      const contact = this.contactFor(request);
      await this.billing.sendAdminAlert({
        kind: 'request',
        reference: `Request #${request.requestNumber}`,
        contactName: contact.name || contact.email,
        contactEmail: contact.email,
        contactPhone: contact.phone,
        companyName: contact.companyName,
        lines: request.items.map((i) => ({
          name: i.name,
          unitPrice: i.unitPrice,
          quantity: i.quantity,
          lineTotal: i.lineTotal,
        })),
        total: null,
        adminUrl: `${this.billing.frontendUrl}/a/requests/${request.id}`,
        note: request.summary,
      });
    } catch (err) {
      this.logger.error(
        `Admin alert failed for request ${request.id}: ${String(err)}`,
      );
    }

    return request;
  }

  // ─── Requests (client reads) ───────────────────────────────────────────────

  async getMyRequests(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    return this.prisma.serviceRequest.findMany({
      where: {
        OR: [
          { userId },
          ...(user?.companyId ? [{ companyId: user.companyId }] : []),
        ],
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
      .findUniqueOrThrow({
        where: { publicToken: token },
        include: requestInclude,
      })
      .catch(() => {
        throw new NotFoundException('Request not found');
      });
  }

  /**
   * Token responses are read over a low-trust channel — anyone holding the link.
   * Once a guest is provisioned an account, the record points at a real company,
   * so strip those fields rather than echoing them back to the link holder.
   */
  private redactForToken<
    T extends { guestEmail?: string | null; user?: unknown; company?: unknown },
  >(entity: T): T {
    if (!entity.guestEmail) return entity; // account-owned: reached via the dashboard
    return { ...entity, user: null, company: null };
  }

  async getByTokenPublic(token: string) {
    return this.redactForToken(await this.getByToken(token));
  }

  // ─── Approval ──────────────────────────────────────────────────────────────

  async approveByToken(token: string) {
    const request = await this.prisma.serviceRequest.findUnique({
      where: { publicToken: token },
    });
    if (!request) throw new NotFoundException('Request not found');
    return this.redactForToken(
      await this.approve(request.id, request.userId ?? null),
    );
  }

  async approveForUser(userId: string, id: string) {
    const request = await this.getMyRequest(userId, id);
    return this.approve(request.id, userId);
  }

  private async approve(id: string, actorId: string | null) {
    const request = await this.prisma.serviceRequest.findUnique({
      where: { id },
      include: requestInclude,
    });
    if (!request) throw new NotFoundException('Request not found');
    if (request.status !== ServiceRequestStatus.QUOTED) {
      throw new BadRequestException(
        'This request has no quote to approve yet.',
      );
    }

    // Approval is the point the lead becomes a customer: give guests a real
    // account so the invoice that follows has somewhere to land.
    const account = await this.billing.provisionAccount(
      this.contactFor(request),
    );

    return this.prisma.serviceRequest.update({
      where: { id },
      data: {
        status: ServiceRequestStatus.APPROVED,
        approvedAt: new Date(),
        userId: request.userId ?? account.userId,
        companyId: account.companyId,
        events: {
          create: {
            status: ServiceRequestStatus.APPROVED,
            actorId: actorId ?? account.userId,
          },
        },
      },
      include: requestInclude,
    });
  }

  // ─── Quote payment ─────────────────────────────────────────────────────────

  async payRequest(userId: string, id: string, reference: string) {
    const request = await this.getMyRequest(userId, id);
    return this.finalizeRequestPayment(request, reference);
  }

  async payRequestByToken(token: string, reference: string) {
    const request = await this.getByToken(token);
    return this.redactForToken(
      await this.finalizeRequestPayment(request, reference),
    );
  }

  /**
   * Settle an invoiced quote. Mirrors finalizeOrderPayment, but the amount due
   * is the quoted figure and the invoice already exists (issued on INVOICED).
   */
  private async finalizeRequestPayment(
    request: Awaited<ReturnType<OndemandService['getByToken']>>,
    reference: string,
  ) {
    if (request.status === ServiceRequestStatus.PAID) return request; // idempotent
    if (request.status !== ServiceRequestStatus.INVOICED) {
      throw new BadRequestException(
        'This request has no invoice awaiting payment yet.',
      );
    }
    const due = request.quotedAmount ?? 0;
    if (due <= 0)
      throw new BadRequestException('This quote has no amount to pay.');

    await this.billing.verifyPayment(reference, due);

    const contact = this.contactFor(request);
    const account = await this.billing.provisionAccount(contact);

    const lines: BilledLine[] = request.items.map((i) => ({
      name: i.name,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
      lineTotal: i.lineTotal,
    }));
    const paidAt = new Date();

    const [updated] = await this.prisma.$transaction([
      this.prisma.serviceRequest.update({
        where: { id: request.id },
        data: {
          status: ServiceRequestStatus.PAID,
          userId: request.userId ?? account.userId,
          companyId: account.companyId,
          events: {
            create: {
              status: ServiceRequestStatus.PAID,
              actorId: account.userId,
            },
          },
        },
        include: requestInclude,
      }),
      this.prisma.transaction.create({
        data: {
          amount: due,
          description: `On-Demand: ${request.summary}`,
          status: 'Paid',
          type: 'one_time',
          paystackRef: reference,
          companyId: account.companyId,
        },
      }),
    ]);

    // The money is already recorded — receipting must never fail the response.
    try {
      // Settle the invoice raised at INVOICED, or raise one now if it's missing.
      const existing = await this.prisma.invoice.findFirst({
        where: { serviceRequestId: request.id, status: InvoiceStatus.SENT },
        orderBy: { createdAt: 'desc' },
      });
      const invoice = existing
        ? await this.billing.markInvoicePaid(existing.id, reference)
        : await this.billing.issueInvoice({
            companyId: account.companyId,
            lines,
            total: due,
            status: InvoiceStatus.PAID,
            paystackRef: reference,
            serviceRequestId: request.id,
          });

      await this.billing.sendReceiptEmail({
        toEmail: contact.email,
        toName: contact.name?.split(/\s+/)[0] || 'there',
        companyName: contact.companyName || contact.email,
        invoiceNumber: invoice.invoiceNumber,
        lines,
        total: due,
        reference,
        paidAt,
        trackUrl: `${this.billing.frontendUrl}/on-demand/quote/${request.publicToken}`,
        isNewAccount: account.isNewAccount,
      });
    } catch (err) {
      this.logger.error(
        `Receipting failed for paid request ${request.id} (${reference}): ${String(err)}`,
      );
    }

    // Independent of receipting: tell the team a paid quote is ready to fulfil.
    try {
      await this.billing.sendAdminAlert({
        kind: 'order',
        reference: `Request #${request.requestNumber}`,
        contactName: contact.name || contact.email,
        contactEmail: contact.email,
        contactPhone: contact.phone,
        companyName: contact.companyName,
        lines,
        total: due,
        adminUrl: `${this.billing.frontendUrl}/a/requests/${request.id}`,
      });
    } catch (err) {
      this.logger.error(
        `Admin alert failed for paid request ${request.id}: ${String(err)}`,
      );
    }

    // In-app notification for the buyer's account. Best-effort — the payment is
    // already recorded and must not depend on this.
    try {
      await this.notifications.create({
        type: NotificationType.ORDER_PAID,
        title: 'On-Demand order confirmed',
        message: `Your payment of ₦${due.toLocaleString('en-NG')} for request #${request.requestNumber} was confirmed. We'll begin work shortly.`,
        userId: account.userId,
        companyId: account.companyId,
        metadata: {
          requestId: request.id,
          requestNumber: request.requestNumber,
        },
      });
    } catch (err) {
      this.logger.error(
        `Notification failed for paid request ${request.id}: ${String(err)}`,
      );
    }

    // In-app bell for the team, alongside the admin email above.
    try {
      await this.notifyAdminsPaid({
        kind: 'request',
        entityId: request.id,
        number: request.requestNumber,
        total: due,
        buyerName: contact.name || contact.email,
      });
    } catch (err) {
      this.logger.error(
        `Admin notification failed for paid request ${request.id}: ${String(err)}`,
      );
    }

    return updated;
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
    const request = await this.prisma.serviceRequest.findUnique({
      where: { id },
    });
    if (!request) throw new NotFoundException('Request not found');
    if (!dto.items.length) {
      throw new BadRequestException(
        'Add at least one line item to send a quote.',
      );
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
    await this.prisma.serviceRequestItem.deleteMany({
      where: { requestId: id },
    });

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
    const request = await this.prisma.serviceRequest.findUnique({
      where: { id },
      include: requestInclude,
    });
    if (!request) throw new NotFoundException('Request not found');

    if (!FLOW[request.status].includes(to)) {
      throw new BadRequestException(
        `Cannot move a ${request.status} request to ${to}.`,
      );
    }
    // PAID is reached by settling the invoice, never by an admin toggling it.
    if (to === ServiceRequestStatus.PAID) {
      throw new BadRequestException(
        'A request becomes PAID when its invoice is settled, not by hand.',
      );
    }

    const data: Record<string, unknown> = {
      status: to,
      events: { create: { status: to, actorId, note } },
    };
    if (to === ServiceRequestStatus.DELIVERED) data.deliveredAt = new Date();

    if (to === ServiceRequestStatus.INVOICED) {
      const account = await this.issueQuoteInvoice(request);
      data.companyId = account.companyId;
      data.userId = request.userId ?? account.userId;
    }

    return this.prisma.serviceRequest.update({
      where: { id },
      data,
      include: requestInclude,
    });
  }

  /**
   * Raise the invoice for an approved quote and email the client a pay link.
   * Idempotent — re-invoicing reuses the outstanding invoice rather than
   * issuing a second one for the same work.
   */
  private async issueQuoteInvoice(
    request: Awaited<ReturnType<OndemandService['adminGet']>>,
  ) {
    const total = request.quotedAmount ?? 0;
    if (total <= 0) {
      throw new BadRequestException('Add a priced quote before invoicing.');
    }

    const contact = this.contactFor(request);
    const account = await this.billing.provisionAccount(contact);

    const lines: BilledLine[] = request.items.map((i) => ({
      name: i.name,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
      lineTotal: i.lineTotal,
    }));

    const outstanding = await this.prisma.invoice.findFirst({
      where: { serviceRequestId: request.id, status: InvoiceStatus.SENT },
      orderBy: { createdAt: 'desc' },
    });
    const invoice =
      outstanding ??
      (await this.billing.issueInvoice({
        companyId: account.companyId,
        lines,
        total,
        status: InvoiceStatus.SENT,
        dueInDays: 14,
        serviceRequestId: request.id,
      }));

    await this.billing.sendInvoiceEmail({
      toEmail: contact.email,
      toName: contact.name?.split(/\s+/)[0] || 'there',
      invoiceNumber: invoice.invoiceNumber,
      reference: `REQ-${request.requestNumber}`,
      lines,
      total,
      dueAt: invoice.dueAt,
      payUrl: `${this.billing.frontendUrl}/on-demand/quote/${request.publicToken}`,
    });

    return account;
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
    const exists = await this.prisma.serviceCategory.findUnique({
      where: { id },
    });
    if (!exists) throw new NotFoundException('Category not found');
    // Slug intentionally left stable across renames.
    return this.prisma.serviceCategory.update({
      where: { id },
      data: { ...dto },
      include: { tasks: { orderBy: { order: 'asc' } } },
    });
  }

  async deleteCategory(id: string) {
    const exists = await this.prisma.serviceCategory.findUnique({
      where: { id },
    });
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
   *  (never trusted from the client) and frozen onto the order.
   *
   *  Works for signed-in buyers and guests alike — a guest must leave an email,
   *  which is both how we reach them and what their account gets provisioned
   *  against once they pay. */
  async createOrder(dto: CreateOrderDto, requester: Requester) {
    const userId = requester?.userId ?? null;
    if (!userId && !dto.guestEmail) {
      throw new BadRequestException(
        'An email address is required to place an order.',
      );
    }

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
        guestName: userId ? null : dto.guestName,
        guestEmail: userId ? null : dto.guestEmail,
        guestPhone: userId ? null : dto.guestPhone,
        guestCompany: userId ? null : dto.guestCompany,
        items: { create: items },
        events: {
          create: {
            status: ServiceOrderStatus.PENDING_PAYMENT,
            actorId: userId,
          },
        },
      },
      include: orderInclude,
    });
  }

  /** Guest reads their order through the emailed magic link. */
  async getOrderByToken(token: string) {
    const order = await this.prisma.serviceOrder.findUnique({
      where: { publicToken: token },
      include: orderInclude,
    });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  async getOrderByTokenPublic(token: string) {
    return this.redactForToken(await this.getOrderByToken(token));
  }

  async getMyOrders(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    return this.prisma.serviceOrder.findMany({
      where: {
        OR: [
          { userId },
          ...(user?.companyId ? [{ companyId: user.companyId }] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
      include: orderInclude,
    });
  }

  /**
   * Counts for the client sidebar badge — quotes awaiting their approval and
   * invoices/orders awaiting their payment. Scoped exactly like getMyOrders:
   * the user's own records plus anything owned by their company.
   */
  async myAttentionCounts(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    const owned = {
      OR: [
        { userId },
        ...(user?.companyId ? [{ companyId: user.companyId }] : []),
      ],
    };
    const [requests, orders] = await Promise.all([
      this.prisma.serviceRequest.count({
        where: { ...owned, status: { in: CLIENT_ATTENTION_REQUESTS } },
      }),
      this.prisma.serviceOrder.count({
        where: { ...owned, status: { in: CLIENT_ATTENTION_ORDERS } },
      }),
    ]);
    return { requests, orders, total: requests + orders };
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
    return this.finalizeOrderPayment(order, reference);
  }

  /** Guest pays through the magic link — same verification, no session needed. */
  async payOrderByToken(token: string, reference: string) {
    const order = await this.getOrderByToken(token);
    return this.redactForToken(
      await this.finalizeOrderPayment(order, reference),
    );
  }

  /**
   * Confirm a paid order: verify with Paystack, make sure the buyer has an
   * account to bill (provisioning one for guests), then write the order, the
   * invoice and the billing-history row together.
   */
  private async finalizeOrderPayment(
    order: Awaited<ReturnType<OndemandService['getOrderByToken']>>,
    reference: string,
  ) {
    if (order.status === ServiceOrderStatus.PAID) return order; // idempotent
    if (order.status !== ServiceOrderStatus.PENDING_PAYMENT) {
      throw new BadRequestException('This order can no longer be paid.');
    }

    await this.billing.verifyPayment(reference, order.total);

    // Every financial record is company-scoped, so settle the account first —
    // this covers guests and signed-in users who never finished onboarding.
    const contact = this.contactFor(order);
    const account = await this.billing.provisionAccount(contact);

    const lines: BilledLine[] = order.items.map((i) => ({
      name: i.name,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
      lineTotal: i.lineTotal,
    }));
    const description = `On-Demand: ${order.items.map((i) => i.name).join(', ')}`;
    const paidAt = new Date();

    const [updated] = await this.prisma.$transaction([
      this.prisma.serviceOrder.update({
        where: { id: order.id },
        data: {
          status: ServiceOrderStatus.PAID,
          paystackRef: reference,
          paidAt,
          // Claim the order for the account we just settled on.
          userId: order.userId ?? account.userId,
          companyId: account.companyId,
          events: {
            create: {
              status: ServiceOrderStatus.PAID,
              actorId: account.userId,
            },
          },
        },
        include: orderInclude,
      }),
      this.prisma.transaction.create({
        data: {
          amount: order.total,
          description,
          status: 'Paid',
          type: 'one_time',
          paystackRef: reference,
          companyId: account.companyId,
        },
      }),
    ]);

    // The money is already recorded — receipting must never fail the response.
    try {
      const invoice = await this.billing.issueInvoice({
        companyId: account.companyId,
        lines,
        total: order.total,
        status: InvoiceStatus.PAID,
        paystackRef: reference,
        serviceOrderId: order.id,
      });

      await this.billing.sendReceiptEmail({
        toEmail: contact.email,
        toName: contact.name?.split(/\s+/)[0] || 'there',
        companyName: contact.companyName || contact.email,
        invoiceNumber: invoice.invoiceNumber,
        lines,
        total: order.total,
        reference,
        paidAt,
        trackUrl: `${this.billing.frontendUrl}/on-demand/track/${order.publicToken}`,
        isNewAccount: account.isNewAccount,
      });
    } catch (err) {
      this.logger.error(
        `Receipting failed for paid order ${order.id} (${reference}): ${String(err)}`,
      );
    }

    // Independent of receipting: tell the team a paid order is ready to fulfil.
    try {
      await this.billing.sendAdminAlert({
        kind: 'order',
        reference: `Order #${order.orderNumber}`,
        contactName: contact.name || contact.email,
        contactEmail: contact.email,
        contactPhone: contact.phone,
        companyName: contact.companyName,
        lines,
        total: order.total,
        adminUrl: `${this.billing.frontendUrl}/a/orders/${order.id}`,
      });
    } catch (err) {
      this.logger.error(
        `Admin alert failed for paid order ${order.id}: ${String(err)}`,
      );
    }

    // Drop an in-app notification for the buyer's account. Best-effort — the
    // payment is already recorded and must not depend on this.
    try {
      await this.notifications.create({
        type: NotificationType.ORDER_PAID,
        title: 'On-Demand order confirmed',
        message: `Your payment of ₦${order.total.toLocaleString('en-NG')} for order #${order.orderNumber} was confirmed. We'll begin work shortly.`,
        userId: account.userId,
        companyId: account.companyId,
        metadata: { orderId: order.id, orderNumber: order.orderNumber },
      });
    } catch (err) {
      this.logger.error(
        `Notification failed for paid order ${order.id}: ${String(err)}`,
      );
    }

    // In-app bell for the team, alongside the admin email above.
    try {
      await this.notifyAdminsPaid({
        kind: 'order',
        entityId: order.id,
        number: order.orderNumber,
        total: order.total,
        buyerName: contact.name || contact.email,
      });
    } catch (err) {
      this.logger.error(
        `Admin notification failed for paid order ${order.id}: ${String(err)}`,
      );
    }

    return updated;
  }

  /** Billing contact for an order or request — the account if there is one,
   *  otherwise the guest lead captured at checkout. */
  private contactFor(entity: {
    user?: { firstName: string; lastName: string; email: string } | null;
    company?: { name: string } | null;
    guestName?: string | null;
    guestEmail?: string | null;
    guestPhone?: string | null;
    guestCompany?: string | null;
  }): BillingContact {
    if (entity.user) {
      return {
        name: `${entity.user.firstName} ${entity.user.lastName}`.trim(),
        email: entity.user.email,
        companyName: entity.company?.name ?? null,
      };
    }
    if (!entity.guestEmail) {
      throw new BadRequestException('No contact email on file for this order.');
    }
    return {
      name: entity.guestName,
      email: entity.guestEmail,
      phone: entity.guestPhone,
      companyName: entity.guestCompany,
    };
  }

  /**
   * Drop an in-app notification into every admin's bell when an On-Demand job is
   * paid. Per-admin rows (userId set) so each surfaces in their own bell and
   * unread count, mirroring how contact-form notifications fan out. Best-effort
   * and awaited by callers inside their own try/catch — never blocks payment.
   */
  private async notifyAdminsPaid(args: {
    kind: 'order' | 'request';
    entityId: string;
    number: number;
    total: number;
    buyerName: string;
  }) {
    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN', isDeleted: false },
      select: { id: true },
    });
    if (admins.length === 0) return;

    const label =
      args.kind === 'order'
        ? `order #${args.number}`
        : `request #${args.number}`;
    const metadata =
      args.kind === 'order'
        ? { orderId: args.entityId, orderNumber: args.number }
        : { requestId: args.entityId, requestNumber: args.number };

    await Promise.all(
      admins.map((a) =>
        this.notifications.create({
          type: NotificationType.ORDER_PAID,
          title: 'New paid On-Demand order',
          message: `${args.buyerName} paid ₦${args.total.toLocaleString('en-NG')} for ${label}.`,
          userId: a.id,
          recipientType: RecipientType.ADMIN,
          metadata,
        }),
      ),
    );
  }

  // Admin
  adminListOrders(status?: ServiceOrderStatus) {
    return this.prisma.serviceOrder.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      include: orderInclude,
    });
  }

  /**
   * Counts for the staff sidebar badges — quotes and orders sitting unattended.
   * Deliberately counts only; the sidebar polls this on every dashboard page, so
   * it must never pull rows.
   */
  async adminAttentionCounts() {
    const [requests, orders] = await Promise.all([
      this.prisma.serviceRequest.count({
        where: { status: { in: ADMIN_ATTENTION_REQUESTS } },
      }),
      this.prisma.serviceOrder.count({
        where: { status: { in: ADMIN_ATTENTION_ORDERS } },
      }),
    ]);
    return { requests, orders, total: requests + orders };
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
      throw new BadRequestException(
        `Cannot move a ${order.status} order to ${to}.`,
      );
    }
    return this.prisma.serviceOrder.update({
      where: { id },
      data: { status: to, events: { create: { status: to, actorId } } },
      include: orderInclude,
    });
  }
}
