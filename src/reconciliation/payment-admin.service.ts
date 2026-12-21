import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Prisma } from 'generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { PaymentService } from 'src/payment/payment.service';
import { ResolvePaymentDto } from 'src/payment/dto/resolve-payment.dto';
import { PAYMENT_RECONCILER, PaymentReconciler } from './payment-reconciler';
import { PaymentLedgerQuery } from './payment-admin.dto';
import {
  CancelBankTransferDto,
  ConfirmBankTransferDto,
} from 'src/payment/dto/bank-transfer.dto';
import { reconciliationErrorCode } from './paystack-webhook.service';

interface LedgerRow {
  id: string;
  reference: string | null;
  amount: number;
  currency: string;
  description: string;
  status: string;
  requiresReview: boolean;
  reviewReason: string | null;
  date: Date;
  source: string;
  companyId: string | null;
  companyName: string | null;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  resolutionReason: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  transferCode: string | null;
}

// The union excludes attempts once a ledger row exists, including pre-link repair cases.
const ledger = Prisma.sql`
  SELECT t."id", t."paystackRef" AS "reference", t."amount", COALESCE(a."currency", 'NGN') AS "currency",
    t."description", t."status", (COALESCE(a."requiresReview", false) OR COALESCE(t."checkoutSnapshot"->>'requiresReview' = 'true', false) OR w."errorCode" IS NOT NULL) AS "requiresReview",
    COALESCE(a."reviewReason", t."checkoutSnapshot"->>'reviewReason', w."errorCode") AS "reviewReason", t."date",
    COALESCE(a."kind", CASE WHEN i."serviceOrderId" IS NOT NULL THEN 'order' WHEN i."serviceRequestId" IS NOT NULL THEN 'request' ELSE 'subscription' END) AS "source",
    c."id" AS "companyId", c."name" AS "companyName",
    COALESCE(a."payerName", concat_ws(' ', u."firstName", u."lastName")) AS "contactName",
    COALESCE(a."payerEmail", t."checkoutSnapshot"->>'payerEmail', u."email") AS "contactEmail", COALESCE(a."payerPhone", u."phoneNumber") AS "contactPhone",
    COALESCE(a."resolution"->>'reason', t."checkoutSnapshot"#>>'{resolution,reason}') AS "resolutionReason",
    COALESCE(a."resolution"->>'note', t."checkoutSnapshot"#>>'{resolution,note}') AS "resolutionNote",
    COALESCE(a."resolution"->>'at', t."checkoutSnapshot"#>>'{resolution,at}') AS "resolvedAt",
    t."checkoutSnapshot"#>>'{bankTransfer,code}' AS "transferCode"
  FROM "Transaction" t
  JOIN "Company" c ON c."id" = t."companyId"
  LEFT JOIN "PaymentAttempt" a ON a."reference" = t."paystackRef"
  LEFT JOIN "Invoice" i ON i."paystackRef" = t."paystackRef"
  LEFT JOIN LATERAL (
    SELECT inbox."errorCode" FROM "PaystackWebhookInbox" inbox
    WHERE inbox."reference" = t."paystackRef" AND inbox."state" = 'REVIEW'
    ORDER BY inbox."createdAt" DESC LIMIT 1
  ) w ON true
  LEFT JOIN LATERAL (
    SELECT usr."firstName", usr."lastName", usr."email", usr."phoneNumber"
    FROM "User" usr
    WHERE usr."id" = t."checkoutSnapshot"->>'ownerUserId'
      OR (t."checkoutSnapshot"->>'ownerUserId' IS NULL AND usr."companyId" = t."companyId")
    ORDER BY usr."createdAt", usr."id" LIMIT 1
  ) u ON true
  UNION ALL
  SELECT a."id", a."reference", (a."amountMinor"::numeric / 100)::double precision AS "amount", a."currency",
    a."description", a."status", (a."requiresReview" OR w."errorCode" IS NOT NULL) AS "requiresReview", COALESCE(a."reviewReason", w."errorCode") AS "reviewReason", a."createdAt" AS "date", a."kind" AS "source",
    c."id" AS "companyId", c."name" AS "companyName", a."payerName" AS "contactName", a."payerEmail" AS "contactEmail", a."payerPhone" AS "contactPhone",
    a."resolution"->>'reason' AS "resolutionReason", a."resolution"->>'note' AS "resolutionNote", a."resolution"->>'at' AS "resolvedAt",
    NULL::text AS "transferCode"
  FROM "PaymentAttempt" a LEFT JOIN "Company" c ON c."id" = a."companyId"
  LEFT JOIN LATERAL (
    SELECT inbox."errorCode" FROM "PaystackWebhookInbox" inbox
    WHERE inbox."reference" = a."reference" AND inbox."state" = 'REVIEW'
    ORDER BY inbox."createdAt" DESC LIMIT 1
  ) w ON true
  WHERE a."transactionId" IS NULL AND NOT EXISTS (SELECT 1 FROM "Transaction" t WHERE t."paystackRef" = a."reference")
`;

export function ledgerProjection(row: LedgerRow) {
  return {
    id: row.id,
    reference: row.reference,
    amount: row.amount,
    currency: row.currency,
    description: row.description,
    status: row.status,
    requiresReview: row.requiresReview,
    reviewReason: row.reviewReason,
    date: row.date,
    source: row.source,
    company: row.companyId
      ? { id: row.companyId, name: row.companyName }
      : null,
    contact: row.contactEmail
      ? {
          name: row.contactName,
          email: row.contactEmail,
          phone: row.contactPhone,
        }
      : null,
    resolutionReason: row.resolutionReason,
    resolutionNote: row.resolutionNote,
    resolvedAt: row.resolvedAt,
    // Transfers have no provider record to recheck; staff confirm them instead.
    canRecheck: !!row.reference && !row.transferCode,
    canResolve:
      !!row.reference && ['Pending', 'Hidden', 'Failed'].includes(row.status),
    transferCode: row.transferCode,
    // An expired invoice stays confirmable: the money may arrive late.
    canConfirmTransfer:
      !!row.transferCode &&
      ['AwaitingTransfer', 'Expired'].includes(row.status),
  };
}

@Injectable()
export class PaymentAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payment: PaymentService,
    @Inject(PAYMENT_RECONCILER) private readonly reconciler: PaymentReconciler,
  ) {}

  async list(query: PaymentLedgerQuery) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > 100000 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new BadRequestException('Invalid payment pagination');
    const filters = [Prisma.sql`true`];
    if (query.status && query.status !== 'all') {
      filters.push(
        query.status === 'Review'
          ? Prisma.sql`"requiresReview" = true`
          : Prisma.sql`"status" = ${query.status}`,
      );
    }
    if (query.search?.trim()) {
      const search = `%${query.search.trim().slice(0, 200)}%`;
      filters.push(
        Prisma.sql`("reference" ILIKE ${search} OR "transferCode" ILIKE ${search} OR "description" ILIKE ${search} OR "companyName" ILIKE ${search} OR "contactEmail" ILIKE ${search} OR "contactName" ILIKE ${search})`,
      );
    }
    const where = Prisma.join(filters, ' AND ');
    const [rows, counts] = await Promise.all([
      this.prisma.$queryRaw<LedgerRow[]>(
        Prisma.sql`WITH payments AS (${ledger}) SELECT * FROM payments WHERE ${where} ORDER BY "date" DESC, "id" DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      ),
      this.prisma.$queryRaw<{ total: bigint }[]>(
        Prisma.sql`WITH payments AS (${ledger}) SELECT count(*) AS total FROM payments WHERE ${where}`,
      ),
    ]);
    return {
      payments: rows.map(ledgerProjection),
      total: Number(counts[0]?.total ?? 0),
      page,
      limit,
    };
  }

  async recheck(actorId: string, reference: string) {
    if (!reference || reference.length > 200)
      throw new BadRequestException('Invalid payment reference');
    const audit = await this.prisma.paymentReviewAction.create({
      data: { reference, actorId, action: 'RECHECK', result: 'REQUESTED' },
    });
    try {
      const outcome = await this.reconciler.reconcile(reference);
      await this.prisma.paymentReviewAction.update({
        where: { id: audit.id },
        data: { result: 'VERIFIED' },
      });
      return {
        message:
          'Provider verification completed. Payment records are up to date.',
        outcome,
      };
    } catch (error) {
      const result = reconciliationErrorCode(error);
      await this.prisma.paymentReviewAction.update({
        where: { id: audit.id },
        data: { result },
      });
      throw error;
    }
  }

  async resolve(actorId: string, reference: string, dto: ResolvePaymentDto) {
    if (!reference || reference.length > 200)
      throw new BadRequestException('Invalid payment reference');
    const attempt = await this.prisma.paymentAttempt.findUnique({
      where: { reference },
    });
    if (!attempt)
      return this.payment.resolvePendingPayment(actorId, reference, dto);
    await this.prisma.$transaction(async (database) => {
      const closed = await database.paymentAttempt.updateMany({
        where: {
          id: attempt.id,
          status: { in: ['Pending', 'Hidden', 'Failed'] },
        },
        data: {
          status: 'Resolved',
          resolution: {
            reason: dto.reason,
            note: dto.note,
            at: new Date().toISOString(),
            actorId,
          },
        },
      });
      if (closed.count !== 1)
        throw new ConflictException('Payment is no longer pending');
      await database.paymentReviewAction.create({
        data: {
          reference,
          actorId,
          action: 'RESOLVE',
          note: dto.note,
          result: dto.reason,
        },
      });
    });
    return {
      message:
        'Attempt closed administratively. A later successful payment can still reconcile.',
    };
  }

  confirmTransfer(
    actorId: string,
    reference: string,
    dto: ConfirmBankTransferDto,
  ) {
    if (!reference || reference.length > 200)
      throw new BadRequestException('Invalid payment reference');
    return this.payment.confirmBankTransfer(
      actorId,
      reference,
      dto.amountReceived,
      dto.note,
    );
  }

  cancelTransfer(
    actorId: string,
    reference: string,
    dto: CancelBankTransferDto,
  ) {
    if (!reference || reference.length > 200)
      throw new BadRequestException('Invalid payment reference');
    return this.payment.cancelBankTransfer(actorId, reference, dto.note);
  }
}
