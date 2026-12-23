import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import slugify from 'slugify';
import { PrismaService } from 'src/prisma/prisma.service';
import { generateCompanyId } from 'src/utils/company.util';
import { VerifyPaymentDto } from 'src/payment/dto/verify-payment.dto';
import {
  addBillingPeriod,
  computePeriodAmount,
  renewalStart,
} from 'src/utils/billing-cycle';
import { Prisma, Transaction, Company } from 'generated/prisma/client';
import { PaystackTransaction } from 'src/paystack/paystack-client';
import {
  CheckoutSnapshot,
  readCheckoutSnapshot,
  readSettlementReview,
  REVIEW_PAYMENT_MESSAGE,
  sameCheckoutPurchase,
  SettlementReview,
} from 'src/payment/payment-snapshot.util';
import { PaymentCheckoutService } from 'src/payment/payment-checkout.service';
import { PaymentReceiptService } from 'src/payment/payment-receipt.service';
import { SubscriptionReceiptPayload } from 'src/payment/payment-receipt.types';

type ActivationInput = {
  userId: string;
  dto: VerifyPaymentDto;
  txData: PaystackTransaction;
  user: Prisma.UserGetPayload<{ include: { company: true } }>;
  existing: Transaction | null;
  savedCheckout: CheckoutSnapshot | null | undefined;
  settleableStatuses: string[];
  transferEvidence?: PaystackTransaction;
};

export type ActivationResult =
  | {
      duplicate: {
        message: string;
        alreadyProcessed: boolean;
        requiresReview: boolean;
      };
    }
  | {
      duplicate?: undefined;
      companyId: string;
      company: Company;
      cycle: string;
      cycleLabel: string;
      planNames: string[];
      effectivePlanIds: string[];
      effectivePlanNames: string[];
      nextBilling: Date;
      paidAt: Date;
      firstPayment: boolean;
      settlementReview: SettlementReview | null;
      updatedUser: Record<string, unknown> | undefined;
    };

/** Records a verified charge and activates the subscription it paid for. */
@Injectable()
export class SubscriptionActivationService {
  constructor(
    private readonly checkout: PaymentCheckoutService,
    private readonly prisma: PrismaService,
    private readonly receipts: PaymentReceiptService,
  ) {}

  async activate({
    userId,
    dto,
    txData,
    user,
    existing,
    savedCheckout,
    settleableStatuses,
    transferEvidence,
  }: ActivationInput): Promise<ActivationResult> {
    let companyId = user.companyId;
    let company = user.company;
    // 3. The next billing date is recomputed under the company row lock below,
    // where the days left on the current period are known.
    const cycle = dto.billingCycle ?? 'monthly';
    let nextBilling = addBillingPeriod(new Date(), cycle);

    // 4. Work out the plan set this payment leaves the company on.
    //
    // 'merge' exists for the marketing checkout, where the customer only ever
    // saw one track. Sending their single purchase through the default
    // 'replace' path would silently cancel every other track they pay for.
    // Within a track the new plan still displaces the old one, so buying
    // Professional while on Essentials is an upgrade, not two IT plans.
    let effectivePlanIds =
      dto.mode === 'merge'
        ? await this.checkout.mergePlanSelection(
            // First-time buyers start with no existing plans; their company
            // placeholder is created atomically when this payment is recorded.
            company?.selectedPlans ?? [],
            dto.selectedPlans,
          )
        : dto.selectedPlans;

    // The invoice, the transaction, and the emails describe what this payment
    // BOUGHT — not everything the company ends up holding. In merge mode those
    // differ, and billing a customer for plans they already paid for last cycle
    // would be wrong on the document even though the charge itself was correct.
    const purchasedPlans = savedCheckout
      ? savedCheckout.lineItems.map((item) => ({
          name: item.name,
          price: item.monthlyAmount,
        }))
      : await this.prisma.plan.findMany({
          where: { id: { in: dto.selectedPlans } },
          select: { name: true, price: true },
        });
    const planNames = purchasedPlans.map((p) => p.name);

    // The company's recurring basis, by contrast, is the full post-merge set:
    // that is what renews next cycle and what the renewal reminder quotes.
    const effectivePlans = await this.prisma.plan.findMany({
      where: { id: { in: effectivePlanIds } },
      select: { name: true, price: true },
    });
    let effectivePlanNames = effectivePlans.map((p) => p.name);
    let recurringAmount = computePeriodAmount(
      effectivePlans.reduce((sum, p) => sum + p.price, 0),
      cycle,
    ).finalAmount;
    const cycleLabel =
      cycle === 'annually'
        ? 'Annual'
        : cycle === 'quarterly'
          ? 'Quarterly'
          : 'Monthly';
    const description = `${planNames.join(' + ')} — ${cycleLabel} Subscription`;

    let updatedUser: Record<string, unknown> | undefined;
    let settlementReview: SettlementReview | null = null;
    // True when this payment is the one that first verifies the company (read under its row lock).
    let firstPayment = false as boolean;
    let invoiceNumber = 0;
    const paidAt = new Date();
    try {
      await this.prisma.$transaction(async (database) => {
        if (!company) {
          const name =
            `${user.firstName} ${user.lastName}`.trim() || user.username;
          company = await database.company.create({
            data: {
              name,
              slug: slugify(name, { lower: true, strict: true }),
              companyID: generateCompanyId(name),
              amount: 0,
            },
          });
        }
        companyId = company.id;
        // Serialize all references for a company before reading its Paid ledger.
        // A per-reference CAS alone cannot prevent an older concurrent checkout
        // from replacing the plans activated by a newer one.
        await database.$queryRaw`
          SELECT "id" FROM "Company" WHERE "id" = ${companyId} FOR UPDATE
        `;
        const currentCompany = await database.company.findUnique({
          where: { id: companyId },
        });
        if (!currentCompany) throw new NotFoundException('Company not found');
        company = currentCompany;
        firstPayment = !currentCompany.paymentVerified;
        nextBilling = addBillingPeriod(
          renewalStart(currentCompany, dto.selectedPlans, paidAt),
          cycle,
        );
        if (dto.mode === 'merge') {
          effectivePlanIds = await this.checkout.mergePlanSelection(
            currentCompany.selectedPlans,
            dto.selectedPlans,
          );
          const lockedPlans = await database.plan.findMany({
            where: { id: { in: effectivePlanIds } },
            select: { name: true, price: true },
          });
          effectivePlanNames = lockedPlans.map((plan) => plan.name);
          recurringAmount = computePeriodAmount(
            lockedPlans.reduce((sum, plan) => sum + plan.price, 0),
            cycle,
          ).finalAmount;
        }
        const confirmedPayments = await database.transaction.findMany({
          where: {
            companyId,
            status: 'Paid',
            // On-demand services also use one_time, but cannot activate or
            // supersede a subscription. Annual/quarterly subscription receipts
            // use the stable Subscription description suffix.
            OR: [
              { type: 'subscription' },
              { type: 'one_time', description: { endsWith: 'Subscription' } },
            ],
            paystackRef: { not: dto.reference },
          },
          select: { paystackRef: true, date: true, checkoutSnapshot: true },
          orderBy: { date: 'desc' },
        });
        const incomingTime = Date.parse(
          savedCheckout?.createdAt ?? txData.created_at ?? '',
        );
        const incomingCreatedAt = Number.isFinite(incomingTime)
          ? incomingTime
          : (existing?.date ?? new Date()).getTime();
        const newerPayment = confirmedPayments.find((payment) => {
          if (!payment.paystackRef) return false;
          if (readSettlementReview(payment.checkoutSnapshot)) return false;
          const priorSnapshot = readCheckoutSnapshot(payment.checkoutSnapshot);
          const storedTime = Date.parse(priorSnapshot?.createdAt ?? '');
          const priorCreatedAt = Number.isFinite(storedTime)
            ? storedTime
            : payment.date.getTime();
          // Preserve the already-confirmed subscription when millisecond times
          // tie, rather than guessing which selection should replace it.
          return priorCreatedAt >= incomingCreatedAt;
        });
        if (newerPayment?.paystackRef) {
          settlementReview = {
            requiresReview: true,
            reviewReason: 'OLDER_CHECKOUT_AFTER_NEWER_PAYMENT',
            reviewedAgainstReference: newerPayment.paystackRef,
            reviewDetectedAt: new Date().toISOString(),
          };
        }
        // Cancelling future renewal does not cancel this successfully paid period.
        const settledTransaction = {
          amount: dto.amount,
          description,
          status: 'Paid',
          paystackRef: dto.reference,
          type: cycle === 'monthly' ? 'subscription' : 'one_time',
          companyId,
        };
        if (existing) {
          const settled = await database.transaction.updateMany({
            where: {
              id: existing.id,
              companyId,
              status: { in: settleableStatuses },
            },
            data: { ...settledTransaction, date: new Date() },
          });
          // The conditional update gives exactly one verifier the right to
          // activate entitlement and emit payment side effects.
          if (settled.count !== 1) {
            throw new ConflictException('Payment is already being recorded');
          }
        } else {
          await database.transaction.create({ data: settledTransaction });
        }
        if (settlementReview) {
          // CAS now holds the payment row lock. Read its latest snapshot so an
          // administrator's simultaneous closure note is preserved as well.
          const settled = await database.transaction.findUnique({
            where: { paystackRef: dto.reference },
          });
          const latestSnapshot = readCheckoutSnapshot(
            settled?.checkoutSnapshot,
          );
          const marked = await database.transaction.updateMany({
            where: { paystackRef: dto.reference, status: 'Paid' },
            data: {
              checkoutSnapshot: {
                ...(latestSnapshot ??
                  savedCheckout ?? {
                    version: 0,
                    ownerUserId: userId,
                    createdAt: new Date(incomingCreatedAt).toISOString(),
                  }),
                ...settlementReview,
              } as Prisma.InputJsonValue,
            },
          });
          if (marked.count !== 1) {
            throw new ConflictException('Payment review could not be recorded');
          }
        }
        if (!settlementReview && savedCheckout) {
          const pendingCheckouts = await database.transaction.findMany({
            where: {
              companyId,
              paystackRef: { not: dto.reference },
              status: { in: ['Pending', 'Hidden', 'Failed'] },
            },
            select: {
              id: true,
              status: true,
              paystackRef: true,
              date: true,
              checkoutSnapshot: true,
            },
          });
          const replacedAt = new Date().toISOString();
          for (const pending of pendingCheckouts) {
            if (!pending.paystackRef) continue;
            const pendingSnapshot = readCheckoutSnapshot(
              pending.checkoutSnapshot,
            );
            if (
              !pendingSnapshot ||
              pendingSnapshot.resolution ||
              readSettlementReview(pending.checkoutSnapshot)
            ) {
              continue;
            }
            const pendingTime = Date.parse(pendingSnapshot.createdAt);
            if (
              !Number.isFinite(pendingTime) ||
              pendingTime >= incomingCreatedAt ||
              !sameCheckoutPurchase(savedCheckout, pendingSnapshot)
            ) {
              continue;
            }
            const replaced = await database.transaction.updateMany({
              where: { id: pending.id, status: pending.status },
              data: {
                status: 'Replaced',
                checkoutSnapshot: {
                  ...pendingSnapshot,
                  replacement: {
                    byReference: dto.reference,
                    at: replacedAt,
                  },
                } as unknown as Prisma.InputJsonValue,
              },
            });
            if (replaced.count === 1) {
              // A checkout can create a local recurring agreement before the
              // customer pays. Record cancellation intent so a late binding
              // cannot leave this duplicate renewing. Active agreements stay
              // untouched.
              await database.billingAgreement.updateMany({
                where: {
                  checkoutReference: pending.paystackRef,
                  status: 'PENDING',
                  subscriptionCode: null,
                },
                data: {
                  cancelRequestedAt: new Date(replacedAt),
                  nextRetryAt: new Date(replacedAt),
                },
              });
            }
          }
        }
        const invoice =
          (await database.invoice.findUnique({
            where: { paystackRef: dto.reference },
          })) ??
          (await database.invoice.create({
            data: {
              companyId,
              planNames,
              subtotal: dto.amount + (dto.discountAmount ?? 0),
              discount: dto.discountAmount ?? 0,
              total: dto.amount,
              billingCycle: cycle,
              paystackRef: dto.reference,
              paidAt,
              nextBilling: settlementReview ? null : nextBilling,
            },
          }));
        invoiceNumber = invoice.invoiceNumber;
        const receiptPayload: SubscriptionReceiptPayload = {
          companyId,
          companyName: company.name,
          companyAddress: company.address ?? null,
          companyEmail: user.email,
          firstName: user.firstName,
          planNames,
          planPrices: purchasedPlans.map((p) => ({
            name: p.name,
            price: p.price,
          })),
          subtotal: dto.amount + (dto.discountAmount ?? 0),
          discount: dto.discountAmount ?? 0,
          total: dto.amount,
          billingCycle: cycle,
          paystackRef: dto.reference,
          paidAt: paidAt.toISOString(),
          invoiceNumber,
          nextBilling: settlementReview ? null : nextBilling.toISOString(),
          requiresReview: !!settlementReview,
        };
        await database.paymentReceiptDelivery.upsert({
          where: { reference: dto.reference },
          create: {
            reference: dto.reference,
            kind: 'subscription',
            payload: receiptPayload,
          },
          update: {},
        });
        if (settlementReview) {
          // This is a real payment, not a replacement activation. Keep the newer
          // plans, billing dates, amount and onboarding state exactly as they are.
          return;
        }
        // 5. Update company subscription details
        // Retain control of an existing provider agreement before replacing the
        // current pointer. This records cancellation identity, not old payments.
        if (company.paystackSubCode) {
          const oldMinor = Math.round((company.amount ?? 0) * 100);
          await database.billingAgreement.upsert({
            where: { subscriptionCode: company.paystackSubCode },
            update: {},
            create: {
              companyId: company.id,
              ownerUserId: userId,
              checkoutReference: `legacy-cancel-${company.id}-${company.paystackSubCode}`,
              description: 'Previous monthly subscription',
              amountMinor: BigInt(
                Number.isSafeInteger(oldMinor) && oldMinor >= 0 ? oldMinor : 0,
              ),
              currency: 'NGN',
              planCode: 'legacy-pending-validation',
              subscriptionCode: company.paystackSubCode,
              customerCode: company.paystackCustomerCode,
              checkoutSnapshot: { version: 0, legacyCancellationOnly: true },
              status: 'ACTIVE',
              autoRenew: true,
              paidThrough: company.nextBilling,
              nextPaymentAt: company.nextBilling,
            },
          });
        }
        await database.company.update({
          where: { id: company.id },
          data: {
            status: 'ACTIVE',
            paymentVerified: true,
            nextBilling,
            gracePeriodEndsAt: null,
            subscriptionType: cycle,
            // A transfer has no Paystack customer; keep any earlier card binding.
            paystackCustomerCode: transferEvidence
              ? company.paystackCustomerCode
              : (txData.customer?.customer_code ?? null),
            // Only the authenticated invoice association can establish the new binding.
            paystackSubCode: null,
            selectedPlans: effectivePlanIds,
            // In replace mode the charge IS the recurring amount. In merge mode the
            // charge covers only the new plan, so the recurring figure is recomputed
            // from the combined set.
            amount: dto.mode === 'merge' ? recurringAmount : dto.amount,
            ...(dto.discountAmount !== undefined
              ? { bundleDiscount: dto.discountAmount }
              : {}),
          },
        });

        updatedUser = await database.user.update({
          where: { id: userId },
          data: { companyId, onboardingCompleted: true },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            username: true,
            phoneNumber: true,
            image: true,
            dob: true,
            createdAt: true,
            city: true,
            address: true,
            state: true,
            country: true,
            gender: true,
            role: true,
            onboardingCompleted: true,
          },
        });
      });
    } catch (error) {
      if (
        (error as { code?: string }).code === 'P2002' ||
        error instanceof ConflictException
      ) {
        const recorded = await this.prisma.transaction.findUnique({
          where: { paystackRef: dto.reference },
        });
        const owner = await this.prisma.user.findUnique({
          where: { id: userId },
        });
        const recordedSnapshot = readCheckoutSnapshot(
          recorded?.checkoutSnapshot,
        );
        if (
          recorded?.status === 'Paid' &&
          recorded.companyId === owner?.companyId &&
          (!recordedSnapshot || recordedSnapshot.ownerUserId === userId)
        ) {
          if (recordedSnapshot)
            await this.receipts.repairPaidInvoice(recorded, recordedSnapshot);
          const review = readSettlementReview(recorded.checkoutSnapshot);
          return {
            duplicate: {
              message: review
                ? REVIEW_PAYMENT_MESSAGE
                : 'Payment already recorded',
              alreadyProcessed: true,
              requiresReview: !!review,
            },
          };
        }
      }
      throw error;
    }
    if (!company || !companyId)
      throw new BadRequestException('Payment could not be recorded');

    return {
      companyId,
      company,
      cycle,
      cycleLabel,
      planNames,
      effectivePlanIds,
      effectivePlanNames,
      nextBilling,
      paidAt,
      firstPayment,
      settlementReview,
      updatedUser,
    };
  }
}
