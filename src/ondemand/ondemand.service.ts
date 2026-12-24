import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import slugify from 'slugify';
import { PrismaService } from 'src/prisma/prisma.service';
import { Prisma } from 'generated/prisma/client';
import type {
  PaymentAttempt,
  PaymentReceiptDelivery,
} from 'generated/prisma/client';
import {
  initializePaystack,
  verifyPaystack,
} from 'src/paystack/paystack-client';
import { processReceiptDeliveries } from 'src/paystack/receipt-delivery';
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
import {
  WITH_CATEGORY_KOBO,
  WITH_TASK_KOBO,
  pricedCategory,
  pricedTask,
} from './catalogue-prices';

function storedText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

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

type PaymentResource = {
  id: string;
  status: string;
  userId: string | null;
  companyId: string | null;
  publicToken: string;
  total?: number;
  quotedAmount?: number | null;
  orderNumber?: number;
  requestNumber?: number;
  summary?: string;
  items: Array<{
    name: string;
    unitPrice: number;
    quantity: number;
    lineTotal: number;
  }>;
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

  async getCatalogue() {
    const categories = await this.prisma.serviceCategory.findMany({
      where: { isActive: true },
      orderBy: { order: 'asc' },
      omit: WITH_CATEGORY_KOBO,
      include: {
        tasks: {
          where: { isActive: true },
          orderBy: { order: 'asc' },
          omit: WITH_TASK_KOBO,
        },
      },
    });
    return categories.map(pricedCategory);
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
      ? (
          await this.prisma.serviceTask.findMany({
            where: { id: { in: dto.taskIds }, isActive: true },
            omit: WITH_TASK_KOBO,
          })
        ).map(pricedTask)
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

  async initializeRequest(userId: string, id: string) {
    const request = await this.getMyRequest(userId, id);
    return this.initializeRequestCheckout(
      request,
      userId,
      `/services/${encodeURIComponent(id)}`,
    );
  }

  async initializeRequestByToken(token: string) {
    const request = await this.getByToken(token);
    return this.initializeRequestCheckout(
      request,
      request.userId ?? undefined,
      `/on-demand/quote/${encodeURIComponent(token)}`,
    );
  }

  private async initializeRequestCheckout(
    request: Awaited<ReturnType<OndemandService['getByToken']>>,
    ownerUserId: string | undefined,
    callbackPath: string,
  ) {
    if (request.status !== ServiceRequestStatus.INVOICED) {
      throw new BadRequestException(
        'This request has no invoice awaiting payment yet.',
      );
    }
    const amountMinor = this.amountMinor(request.quotedAmount ?? 0);
    const contact = this.contactFor(request);
    const lines: BilledLine[] = request.items.map((item) => ({
      name: item.name,
      unitPrice: item.unitPrice,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
    }));
    return this.createOnDemandAttempt({
      kind: 'request',
      resourceId: request.id,
      ownerUserId,
      companyId: request.companyId,
      contact,
      description: `On-Demand: ${request.summary}`,
      amountMinor,
      callbackPath,
      snapshot: {
        summary: request.summary,
        quotedAmount: request.quotedAmount,
        items: lines,
        requestNumber: request.requestNumber,
        publicToken: request.publicToken,
        userId: request.userId,
        companyId: request.companyId,
      },
    });
  }

  async payRequest(userId: string, id: string, reference: string) {
    const request = await this.getMyRequest(userId, id);
    await this.reconcileBoundPayment(reference, 'request', request.id);
    return this.getByToken(request.publicToken);
  }

  async payRequestByToken(token: string, reference: string) {
    const request = await this.getByToken(token);
    await this.reconcileBoundPayment(reference, 'request', request.id);
    return this.redactForToken(await this.getByToken(token));
  }

  async reconcilePayment(reference: string) {
    return this.reconcileBoundPayment(reference);
  }

  private amountMinor(amount: number) {
    const minor = Math.round(amount * 100);
    if (!Number.isSafeInteger(minor) || minor <= 0 || minor / 100 !== amount) {
      throw new BadRequestException('This purchase has an invalid amount.');
    }
    return minor;
  }

  private async createOnDemandAttempt(args: {
    kind: 'order' | 'request';
    resourceId: string;
    ownerUserId?: string;
    companyId: string | null;
    contact: BillingContact;
    description: string;
    amountMinor: number;
    callbackPath: string;
    snapshot: Record<string, unknown>;
  }) {
    const reference = `staxis-ondemand-${randomUUID()}`;
    const frontendOrigin = new URL(
      this.billing.frontendUrl.split(',')[0].trim(),
    ).origin;
    const snapshot = {
      ...args.snapshot,
      contact: {
        name: args.contact.name ?? null,
        email: args.contact.email.trim().toLowerCase(),
        phone: args.contact.phone ?? null,
        companyName: args.contact.companyName ?? null,
      },
    };
    await this.prisma.paymentAttempt.create({
      data: {
        reference,
        kind: args.kind,
        resourceId: args.resourceId,
        ownerUserId: args.ownerUserId,
        companyId: args.companyId,
        payerEmail: args.contact.email.trim().toLowerCase(),
        payerName: args.contact.name ?? null,
        payerPhone: args.contact.phone ?? null,
        description: args.description,
        amountMinor: BigInt(args.amountMinor),
        currency: 'NGN',
        status: 'Pending',
        snapshot: snapshot,
      },
    });
    try {
      const checkout = await initializePaystack({
        email: args.contact.email.trim().toLowerCase(),
        amount: args.amountMinor,
        currency: 'NGN',
        reference,
        callback_url: new URL(args.callbackPath, frontendOrigin).toString(),
      });
      const checkoutBound = await this.prisma.paymentAttempt.updateMany({
        where: { reference, status: 'Pending' },
        data: { authorizationUrl: checkout.authorizationUrl },
      });
      if (checkoutBound.count !== 1) {
        throw new ConflictException({
          code: 'PAYMENT_ATTEMPT_CLOSED',
          message: 'This checkout attempt is no longer available.',
        });
      }
      return {
        reference,
        authorizationUrl: checkout.authorizationUrl,
        amount: args.amountMinor / 100,
        currency: 'NGN' as const,
      };
    } catch (error) {
      await this.prisma.paymentAttempt.updateMany({
        where: { reference, status: 'Pending' },
        data: { status: 'Failed', reviewReason: 'INITIALIZATION_FAILED' },
      });
      throw error;
    }
  }

  private async reconcileBoundPayment(
    reference: string,
    expectedKind?: 'order' | 'request',
    expectedResourceId?: string,
  ) {
    const attempt = await this.prisma.paymentAttempt.findUnique({
      where: { reference },
    });
    if (!attempt || !['order', 'request'].includes(attempt.kind)) {
      throw new BadRequestException({
        code: 'PAYMENT_MISMATCH',
        message: 'Payment reference is not bound to an on-demand purchase.',
      });
    }
    if (
      (expectedKind && attempt.kind !== expectedKind) ||
      (expectedResourceId && attempt.resourceId !== expectedResourceId)
    ) {
      throw new BadRequestException({
        code: 'PAYMENT_MISMATCH',
        message: 'Payment reference does not belong to this purchase.',
      });
    }

    const provider = await verifyPaystack(reference);
    if (provider.status !== 'success') {
      if (['failed', 'abandoned', 'reversed'].includes(provider.status)) {
        await this.prisma.paymentAttempt.updateMany({
          where: { reference, status: { in: ['Pending', 'Failed'] } },
          data: { status: 'Failed' },
        });
      }
      throw new BadRequestException({
        code: 'PAYMENT_NOT_SUCCESSFUL',
        message: 'Payment has not succeeded.',
        paymentStatus: provider.status,
      });
    }
    const expectedMinor = Number(attempt.amountMinor);
    const providerEmail = provider.customer?.email?.trim().toLowerCase();
    const payerMatches =
      providerEmail === attempt.payerEmail.trim().toLowerCase();
    if (
      provider.reference !== attempt.reference ||
      !Number.isSafeInteger(expectedMinor) ||
      expectedMinor <= 0 ||
      provider.amount !== expectedMinor ||
      provider.currency !== attempt.currency ||
      !providerEmail ||
      !payerMatches
    ) {
      await this.prisma.paymentAttempt.updateMany({
        where: { reference, status: { in: ['Pending', 'Failed'] } },
        data: {
          status: 'Failed',
          requiresReview: true,
          reviewReason: 'PROVIDER_DETAILS_MISMATCH',
          resolution: {
            providerReferenceMatches: provider.reference === attempt.reference,
            providerAmount: provider.amount,
            providerCurrency: provider.currency,
            providerPayerMatches: payerMatches,
          },
        },
      });
      throw new BadRequestException({
        code: 'PAYMENT_MISMATCH',
        message: 'Payment details did not match the stored purchase.',
      });
    }

    const existingTransaction = attempt.transactionId
      ? await this.prisma.transaction.findUnique({
          where: { id: attempt.transactionId },
        })
      : null;
    const snapshot = attempt.snapshot as Record<string, unknown>;
    const contactData = snapshot.contact as Record<string, unknown>;
    const contact: BillingContact = {
      name: storedText(contactData.name, attempt.payerName ?? ''),
      email: attempt.payerEmail,
      phone: (contactData.phone as string | null) ?? attempt.payerPhone,
      companyName: (contactData.companyName as string | null) ?? null,
    };
    const account = existingTransaction
      ? {
          userId: attempt.ownerUserId ?? '',
          companyId: existingTransaction.companyId,
          isNewAccount: false,
        }
      : attempt.companyId
        ? {
            userId: attempt.ownerUserId ?? '',
            companyId: attempt.companyId,
            isNewAccount: false,
          }
        : await this.billing.provisionAccount(contact);

    const outcome = await this.prisma.$transaction(async (tx) => {
      if (attempt.kind === 'order') {
        await tx.$queryRaw`SELECT "id" FROM "ServiceOrder" WHERE "id" = ${attempt.resourceId} FOR UPDATE`;
      } else {
        await tx.$queryRaw`SELECT "id" FROM "ServiceRequest" WHERE "id" = ${attempt.resourceId} FOR UPDATE`;
      }
      const currentAttempt = await tx.paymentAttempt.findUnique({
        where: { reference },
      });
      if (!currentAttempt)
        throw new NotFoundException('Payment attempt not found.');
      const alreadyRecorded = currentAttempt.transactionId
        ? await tx.transaction.findUnique({
            where: { id: currentAttempt.transactionId },
          })
        : await tx.transaction.findUnique({
            where: { paystackRef: reference },
          });
      const resource = (
        attempt.kind === 'order'
          ? await tx.serviceOrder.findUnique({
              where: { id: attempt.resourceId },
              include: orderInclude,
            })
          : await tx.serviceRequest.findUnique({
              where: { id: attempt.resourceId },
              include: requestInclude,
            })
      ) as PaymentResource | null;
      if (!resource) throw new NotFoundException('Purchase not found.');

      if (alreadyRecorded) {
        let invoice = await tx.invoice.findUnique({
          where: { paystackRef: reference },
        });
        const invoiceMatches =
          invoice &&
          invoice.kind === 'on_demand' &&
          (attempt.kind === 'order'
            ? invoice.serviceOrderId === resource.id
            : invoice.serviceRequestId === resource.id);
        const transactionMatches =
          alreadyRecorded.type === 'one_time' &&
          Math.round(alreadyRecorded.amount * 100) ===
            Number(currentAttempt.amountMinor);
        if (!transactionMatches || (invoice && !invoiceMatches)) {
          await tx.paymentAttempt.update({
            where: { reference },
            data: {
              status: 'Paid',
              requiresReview: true,
              reviewReason: !transactionMatches
                ? 'LEDGER_ASSOCIATION_MISMATCH'
                : 'INVOICE_ASSOCIATION_MISMATCH',
              resolution: {
                transactionMatches,
                invoiceMatches: invoice ? !!invoiceMatches : null,
              },
            },
          });
          return {
            attempt: currentAttempt,
            resource,
            activated: false,
            alreadyProcessed: true,
            requiresReview: true,
            contact,
            total: Number(currentAttempt.amountMinor) / 100,
            companyId: alreadyRecorded.companyId,
          };
        }
        if (!invoice)
          invoice = await this.createPaidInvoice(
            tx,
            attempt.kind as 'order' | 'request',
            resource,
            currentAttempt,
            alreadyRecorded.companyId,
            true,
          );
        if (!currentAttempt.transactionId) {
          await tx.paymentAttempt.update({
            where: { reference },
            data: {
              status: 'Paid',
              paidAt: currentAttempt.paidAt ?? new Date(),
              transactionId: alreadyRecorded.id,
              companyId: alreadyRecorded.companyId,
            },
          });
        }
        await this.queueReceipt(
          tx,
          currentAttempt,
          attempt.kind as 'order' | 'request',
          invoice,
          provider,
          false,
        );
        return {
          attempt: currentAttempt,
          resource,
          activated: false,
          alreadyProcessed: true,
          requiresReview: currentAttempt.requiresReview,
          contact,
          total: Number(currentAttempt.amountMinor) / 100,
          companyId: alreadyRecorded.companyId,
        };
      }

      const frozen = currentAttempt.snapshot as Record<string, unknown>;
      const frozenAmount = Number(currentAttempt.amountMinor);
      const frozenLines = this.canonicalLines(frozen.items);
      const currentLines = this.canonicalLines(resource.items);
      const currentAmount =
        attempt.kind === 'order'
          ? Number(resource.total)
          : Number(resource.quotedAmount);
      const expectedAmount =
        attempt.kind === 'order'
          ? Number(frozen.total)
          : Number(frozen.quotedAmount);
      const ownerChanged =
        resource.userId !== ((frozen.userId as string | null) ?? null) ||
        resource.companyId !== ((frozen.companyId as string | null) ?? null);
      const detailsChanged =
        !Number.isSafeInteger(Math.round(currentAmount * 100)) ||
        Math.round(currentAmount * 100) !== frozenAmount ||
        Math.round(expectedAmount * 100) !== frozenAmount ||
        JSON.stringify(currentLines) !== JSON.stringify(frozenLines);
      const payable =
        attempt.kind === 'order'
          ? resource.status === ServiceOrderStatus.PENDING_PAYMENT
          : resource.status === ServiceRequestStatus.INVOICED;
      const reviewReason = !payable
        ? `RESOURCE_${resource.status}`
        : ownerChanged
          ? 'RESOURCE_OWNER_CHANGED'
          : detailsChanged
            ? 'RESOURCE_PRICE_OR_LINES_CHANGED'
            : null;
      const activated = reviewReason === null;
      const companyId = account.companyId;
      const total = frozenAmount / 100;
      const transaction = await tx.transaction.create({
        data: {
          amount: total,
          description: currentAttempt.description,
          status: 'Paid',
          type: 'one_time',
          paystackRef: reference,
          companyId,
        },
      });
      let updatedResource: PaymentResource = resource;
      if (activated && attempt.kind === 'order') {
        updatedResource = await tx.serviceOrder.update({
          where: { id: resource.id },
          data: {
            status: ServiceOrderStatus.PAID,
            paystackRef: reference,
            paidAt: new Date(),
            userId: resource.userId ?? (account.userId || undefined),
            companyId,
            events: {
              create: {
                status: ServiceOrderStatus.PAID,
                actorId: account.userId,
              },
            },
          },
          include: orderInclude,
        });
      } else if (activated) {
        updatedResource = await tx.serviceRequest.update({
          where: { id: resource.id },
          data: {
            status: ServiceRequestStatus.PAID,
            userId: resource.userId ?? (account.userId || undefined),
            companyId,
            events: {
              create: {
                status: ServiceRequestStatus.PAID,
                actorId: account.userId,
              },
            },
          },
          include: requestInclude,
        });
      }
      const invoice = await this.createPaidInvoice(
        tx,
        attempt.kind as 'order' | 'request',
        resource,
        currentAttempt,
        companyId,
        !activated,
      );
      await tx.paymentAttempt.update({
        where: { reference },
        data: {
          status: 'Paid',
          paidAt: new Date(),
          companyId,
          transactionId: transaction.id,
          requiresReview: !activated,
          reviewReason,
          resolution: reviewReason
            ? {
                ...(currentAttempt.resolution &&
                typeof currentAttempt.resolution === 'object' &&
                !Array.isArray(currentAttempt.resolution)
                  ? (currentAttempt.resolution as Record<string, unknown>)
                  : {}),
                reason: reviewReason,
              }
            : Prisma.DbNull,
        },
      });
      if (activated) {
        await this.closeDuplicateAttempts(
          tx,
          currentAttempt,
          attempt.kind as 'order' | 'request',
        );
      }
      await this.queueReceipt(
        tx,
        currentAttempt,
        attempt.kind as 'order' | 'request',
        invoice,
        provider,
        account.isNewAccount,
      );
      return {
        attempt: currentAttempt,
        resource: updatedResource,
        activated,
        alreadyProcessed: false,
        requiresReview: !activated,
        contact,
        total,
        companyId,
      };
    });
    if (!outcome.alreadyProcessed)
      await this.sendOnDemandPaidNotifications(outcome);
    return {
      alreadyProcessed: outcome.alreadyProcessed,
      requiresReview: outcome.requiresReview,
      message: outcome.requiresReview
        ? 'Payment recorded for administrator review.'
        : 'Payment reconciled successfully.',
    };
  }

  private canonicalLines(value: unknown): BilledLine[] {
    if (!Array.isArray(value)) return [];
    return value.map((item) => {
      const line = item as Record<string, unknown>;
      return {
        name: String(line.name),
        unitPrice: Number(line.unitPrice),
        quantity: Number(line.quantity),
        lineTotal: Number(line.lineTotal),
      };
    });
  }

  private async closeDuplicateAttempts(
    tx: Prisma.TransactionClient,
    winner: PaymentAttempt,
    kind: 'order' | 'request',
  ) {
    if (!(winner.createdAt instanceof Date)) return;
    const siblings = await tx.paymentAttempt.findMany({
      where: {
        kind,
        resourceId: winner.resourceId,
        ownerUserId: winner.ownerUserId,
        companyId: winner.companyId,
        payerEmail: winner.payerEmail,
        amountMinor: winner.amountMinor,
        currency: winner.currency,
        status: { in: ['Pending', 'Failed'] },
        requiresReview: false,
        resolution: { equals: Prisma.DbNull },
        createdAt: { lt: winner.createdAt },
      },
    });
    const purchaseSnapshot = (value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
      const snapshot = value as Record<string, unknown>;
      const fields =
        kind === 'order'
          ? [
              'total',
              'items',
              'orderNumber',
              'publicToken',
              'userId',
              'companyId',
            ]
          : [
              'summary',
              'quotedAmount',
              'items',
              'requestNumber',
              'publicToken',
              'userId',
              'companyId',
            ];
      const purchase: Record<string, unknown> = {};
      for (const field of fields) purchase[field] = snapshot[field] ?? null;
      purchase.items = this.canonicalLines(snapshot.items);
      return JSON.stringify(purchase);
    };
    const expectedSnapshot = purchaseSnapshot(winner.snapshot);
    if (expectedSnapshot === null) return;
    for (const sibling of siblings) {
      if (
        sibling.kind !== kind ||
        sibling.resourceId !== winner.resourceId ||
        sibling.ownerUserId !== winner.ownerUserId ||
        sibling.companyId !== winner.companyId ||
        sibling.payerEmail !== winner.payerEmail ||
        sibling.amountMinor !== winner.amountMinor ||
        sibling.currency !== winner.currency ||
        !['Pending', 'Failed'].includes(sibling.status) ||
        sibling.requiresReview ||
        sibling.resolution !== null ||
        !(sibling.createdAt instanceof Date) ||
        sibling.createdAt >= winner.createdAt
      ) {
        continue;
      }
      if (purchaseSnapshot(sibling.snapshot) !== expectedSnapshot) continue;
      await tx.paymentAttempt.updateMany({
        where: {
          reference: sibling.reference,
          status: sibling.status,
          requiresReview: false,
          resolution: { equals: Prisma.DbNull },
        },
        data: {
          status: 'Replaced',
          reviewReason: null,
          resolution: {
            replacedBy: winner.reference,
            replacedAt: new Date().toISOString(),
            reason: 'DUPLICATE_CHECKOUT_REPLACED',
          },
        },
      });
    }
  }

  private async createPaidInvoice(
    tx: Prisma.TransactionClient,
    kind: 'order' | 'request',
    resource: PaymentResource,
    attempt: PaymentAttempt,
    companyId: string,
    review: boolean,
  ) {
    if (!review && kind === 'request') {
      const outstanding = await tx.invoice.findFirst({
        where: { serviceRequestId: resource.id, status: InvoiceStatus.SENT },
        orderBy: { createdAt: 'desc' },
      });
      if (outstanding)
        return tx.invoice.update({
          where: { id: outstanding.id },
          data: {
            status: InvoiceStatus.PAID,
            paystackRef: attempt.reference,
            paidAt: new Date(),
          },
        });
    }
    const lines = this.canonicalLines(
      (attempt.snapshot as Record<string, unknown>).items,
    );
    const total = Number(attempt.amountMinor) / 100;
    return tx.invoice.create({
      data: {
        companyId,
        kind: 'on_demand',
        status: InvoiceStatus.PAID,
        planNames: lines.map((line) => line.name),
        subtotal: total,
        discount: 0,
        total,
        billingCycle: 'one_time',
        paystackRef: attempt.reference,
        paidAt: new Date(),
        lineItems: lines as unknown as Prisma.InputJsonValue,
        serviceOrderId: kind === 'order' ? resource.id : undefined,
        serviceRequestId: kind === 'request' ? resource.id : undefined,
      },
    });
  }

  private async queueReceipt(
    tx: Prisma.TransactionClient,
    attempt: PaymentAttempt,
    kind: 'order' | 'request',
    invoice: { invoiceNumber: number },
    provider: Awaited<ReturnType<typeof verifyPaystack>>,
    isNewAccount: boolean,
  ) {
    const snapshot = attempt.snapshot as Record<string, unknown>;
    const contact = snapshot.contact as Record<string, unknown>;
    const token = encodeURIComponent(storedText(snapshot.publicToken));
    const payload = {
      toEmail: attempt.payerEmail,
      toName:
        storedText(contact.name, attempt.payerName ?? 'there').split(
          /\s+/,
        )[0] || 'there',
      companyName: storedText(contact.companyName, attempt.payerEmail),
      invoiceNumber: invoice.invoiceNumber,
      lines: this.canonicalLines(snapshot.items),
      total: Number(attempt.amountMinor) / 100,
      reference: attempt.reference,
      paidAt:
        provider.paid_at ?? provider.created_at ?? new Date().toISOString(),
      trackUrl: `${this.billing.frontendUrl}/on-demand/${kind === 'order' ? 'track' : 'quote'}/${token}`,
      isNewAccount,
    };
    await tx.paymentReceiptDelivery.upsert({
      where: { reference: attempt.reference },
      create: {
        reference: attempt.reference,
        kind,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
      update: {},
    });
  }

  async retryReceiptDeliveries() {
    await processReceiptDeliveries(
      this.prisma,
      ['order', 'request'],
      async (job: PaymentReceiptDelivery) => {
        const payload = job.payload as Record<string, unknown>;
        await this.billing.sendReceiptEmail({
          toEmail: String(payload.toEmail),
          toName: String(payload.toName),
          companyName: String(payload.companyName),
          invoiceNumber: Number(payload.invoiceNumber),
          lines: this.canonicalLines(payload.lines),
          total: Number(payload.total),
          reference: String(payload.reference),
          paidAt: new Date(String(payload.paidAt)),
          trackUrl: String(payload.trackUrl),
          isNewAccount: payload.isNewAccount === true,
          strictDelivery: true,
        });
      },
    );
  }

  private async sendOnDemandPaidNotifications(outcome: {
    attempt: PaymentAttempt;
    resource: PaymentResource;
    activated: boolean;
    contact: BillingContact;
    total: number;
    companyId: string;
  }) {
    if (!outcome.activated) return;
    const { attempt, resource, contact, total, companyId } = outcome;
    const kind = attempt.kind as 'order' | 'request';
    try {
      await this.billing.sendAdminAlert({
        kind,
        reference:
          kind === 'order'
            ? `Order #${resource.orderNumber}`
            : `Request #${resource.requestNumber}`,
        contactName: contact.name || contact.email,
        contactEmail: contact.email,
        contactPhone: contact.phone,
        companyName: contact.companyName,
        lines: this.canonicalLines(
          (attempt.snapshot as Record<string, unknown>).items,
        ),
        total,
        adminUrl: `${this.billing.frontendUrl}/a/${kind === 'order' ? 'orders' : 'requests'}/${resource.id}`,
      });
    } catch (error) {
      this.logger.error(
        `Admin payment alert failed for ${attempt.reference}: ${String(error)}`,
      );
    }
    try {
      if (attempt.ownerUserId || resource.userId)
        await this.notifications.create({
          type: NotificationType.ORDER_PAID,
          title: 'On-Demand purchase confirmed',
          message: `Your payment of ₦${total.toLocaleString('en-NG')} was confirmed.`,
          userId: attempt.ownerUserId ?? resource.userId ?? undefined,
          companyId,
          metadata: { reference: attempt.reference, resourceId: resource.id },
        });
    } catch (error) {
      this.logger.error(
        `Payment notification failed for ${attempt.reference}: ${String(error)}`,
      );
    }
    try {
      await this.notifyAdminsPaid({
        kind,
        entityId: resource.id,
        number:
          kind === 'order'
            ? Number(resource.orderNumber)
            : Number(resource.requestNumber),
        total,
        buyerName: contact.name || contact.email,
      });
    } catch (error) {
      this.logger.error(
        `Admin notification failed for ${attempt.reference}: ${String(error)}`,
      );
    }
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
  async getFullCatalogue() {
    const categories = await this.prisma.serviceCategory.findMany({
      orderBy: { order: 'asc' },
      omit: WITH_CATEGORY_KOBO,
      include: {
        tasks: { orderBy: { order: 'asc' }, omit: WITH_TASK_KOBO },
      },
    });
    return categories.map(pricedCategory);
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
      omit: WITH_TASK_KOBO,
    });
    const byId = new Map(tasks.map((t) => [t.id, pricedTask(t)]));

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
  async initializeOrder(userId: string, id: string) {
    const order = await this.getMyOrder(userId, id);
    return this.initializeOrderCheckout(
      order,
      userId,
      `/services/orders/${encodeURIComponent(id)}`,
    );
  }

  async initializeOrderByToken(token: string) {
    const order = await this.getOrderByToken(token);
    return this.initializeOrderCheckout(
      order,
      order.userId ?? undefined,
      `/on-demand/track/${encodeURIComponent(token)}`,
    );
  }

  private async initializeOrderCheckout(
    order: Awaited<ReturnType<OndemandService['getOrderByToken']>>,
    ownerUserId: string | undefined,
    callbackPath: string,
  ) {
    if (order.status !== ServiceOrderStatus.PENDING_PAYMENT) {
      throw new BadRequestException('This order can no longer be paid.');
    }
    const amountMinor = this.amountMinor(order.total);
    const contact = this.contactFor(order);
    const lines: BilledLine[] = order.items.map((item) => ({
      name: item.name,
      unitPrice: item.unitPrice,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
    }));
    return this.createOnDemandAttempt({
      kind: 'order',
      resourceId: order.id,
      ownerUserId,
      companyId: order.companyId,
      contact,
      description: `On-Demand: ${lines.map((line) => line.name).join(', ')}`,
      amountMinor,
      callbackPath,
      snapshot: {
        total: order.total,
        items: lines,
        orderNumber: order.orderNumber,
        publicToken: order.publicToken,
        userId: order.userId,
        companyId: order.companyId,
      },
    });
  }

  async payOrder(userId: string, id: string, reference: string) {
    const order = await this.getMyOrder(userId, id);
    await this.reconcileBoundPayment(reference, 'order', order.id);
    return this.getOrderByToken(order.publicToken);
  }

  /** Guest pays through the magic link — same verification, no session needed. */
  async payOrderByToken(token: string, reference: string) {
    const order = await this.getOrderByToken(token);
    await this.reconcileBoundPayment(reference, 'order', order.id);
    return this.redactForToken(await this.getOrderByToken(token));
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
