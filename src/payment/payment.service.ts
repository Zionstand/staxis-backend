import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { VerifyPaymentDto } from './dto/verify-payment.dto';
import { MailService } from 'src/mail/mail.service';
import { InvoiceService } from 'src/invoice/invoice.service';
import { PaymentConfirmationEmail } from 'emails/payment-confirmation-email';
import { AdminPaymentNotificationEmail } from 'emails/admin-payment-notification-email';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NOTIFICATION_EVENTS } from 'src/notification/events/notification.events';
import { NotificationType, RecipientType } from 'src/notification/enums/notification-type.enum';

@Injectable()
export class PaymentService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private invoiceService: InvoiceService,
    private eventEmitter: EventEmitter2,
  ) {}

  async verifyPayment(userId: string, dto: VerifyPaymentDto) {
    // 1. Verify transaction with Paystack
    const res = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(dto.reference)}`,
      {
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
          'Content-Type': 'application/json',
        },
      },
    );

    const body = (await res.json()) as any;

    if (!res.ok) {
      throw new BadRequestException(
        body?.message ?? 'Paystack verification failed',
      );
    }

    if (!body.status || body.data?.status !== 'success') {
      throw new BadRequestException(
        body?.message ?? 'Payment was not successful',
      );
    }

    const txData = body.data;

    // 2. Find user + company
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { company: true },
    });

    if (!user) throw new NotFoundException('User not found');
    if (!user.companyId || !user.company) {
      throw new BadRequestException('Company not found');
    }

    // Prevent duplicate processing
    const existing = await this.prisma.transaction.findUnique({
      where: { paystackRef: dto.reference },
    });
    if (existing) {
      return { message: 'Payment already recorded', alreadyProcessed: true };
    }

    // 3. Calculate next billing date based on billing cycle
    const cycle = dto.billingCycle ?? 'monthly';
    const nextBilling = new Date();
    if (cycle === 'quarterly') {
      nextBilling.setDate(nextBilling.getDate() + 90);
    } else if (cycle === 'annually') {
      nextBilling.setFullYear(nextBilling.getFullYear() + 1);
    } else {
      nextBilling.setDate(nextBilling.getDate() + 30);
    }

    // 4. Resolve plan IDs to names + prices BEFORE company update (needed for notifications + invoice)
    const plans = await this.prisma.plan.findMany({
      where: { id: { in: dto.selectedPlans } },
      select: { name: true, price: true },
    });
    const planNames = plans.map((p) => p.name);
    const cycleLabel =
      cycle === 'annually'
        ? 'Annual'
        : cycle === 'quarterly'
          ? 'Quarterly'
          : 'Monthly';
    const description = `${planNames.join(' + ')} — ${cycleLabel} Subscription`;

    // 5. Update company subscription details
    await this.prisma.company.update({
      where: { id: user.companyId },
      data: {
        status: 'ACTIVE',
        paymentVerified: true,
        nextBilling,
        gracePeriodEndsAt: null,
        subscriptionType: cycle,
        paystackCustomerCode: txData.customer?.customer_code ?? null,
        paystackSubCode: txData.subscription?.subscription_code ?? null,
        selectedPlans: dto.selectedPlans,
        amount: dto.amount,
        ...(dto.discountAmount !== undefined
          ? { bundleDiscount: dto.discountAmount }
          : {}),
      },
    });

    // 6. Fire notifications (non-blocking)
    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.PAYMENT_SUCCESSFUL,
      title: 'Payment Successful',
      message: `Your payment of ₦${dto.amount.toLocaleString()} was confirmed. Subscription is now active.`,
      userId,
      companyId: user.companyId,
      recipientType: RecipientType.USER,
      metadata: { reference: dto.reference, amount: dto.amount, plans: planNames },
    });

    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.PLAN_SUBSCRIBED,
      title: 'Subscription Activated',
      message: `Your company is now subscribed to: ${planNames.join(', ')}.`,
      companyId: user.companyId,
      recipientType: RecipientType.USER,
      metadata: { plans: dto.selectedPlans, billingCycle: cycle, nextBilling },
    });

    await this.prisma.transaction.create({
      data: {
        amount: dto.amount,
        description,
        status: 'Paid',
        paystackRef: dto.reference,
        type: cycle === 'monthly' ? 'subscription' : 'one_time',
        companyId: user.companyId,
      },
    });

    // 7. Mark onboarding complete and fetch updated user for response
    const updatedUser = await this.prisma.user.update({
      where: { id: userId },
      data: { onboardingCompleted: true },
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

    // 8. Generate invoice record + PDF, then send emails (non-blocking)
    const paidAt = new Date();
    const subtotal = dto.amount + (dto.discountAmount ?? 0);

    let invoicePdfBase64: string | undefined;
    let invoiceNumber = 0;
    try {
      const invoice = await this.invoiceService.createInvoiceRecord({
        companyId: user.companyId,
        planNames,
        subtotal,
        discount: dto.discountAmount ?? 0,
        total: dto.amount,
        billingCycle: cycle,
        paystackRef: dto.reference,
        nextBilling,
      });
      invoiceNumber = invoice.invoiceNumber;
      invoicePdfBase64 = await this.invoiceService.generatePdfBase64({
        invoiceNumber,
        companyName: user.company!.name,
        companyAddress: user.company!.address ?? null,
        companyEmail: user.email,
        planNames,
        planPrices: plans.map((p) => ({ name: p.name, price: p.price })),
        subtotal,
        discount: dto.discountAmount ?? 0,
        total: dto.amount,
        billingCycle: cycle,
        paystackRef: dto.reference,
        paidAt,
        nextBilling,
      });
    } catch (err) {
      console.error('Invoice generation failed:', err);
    }

    await this.mail.sendMail({
      toEmail: user.email,
      toName: user.firstName,
      subject: `Your Staxis Subscription is Active | Payment Confirmed`,
      html: PaymentConfirmationEmail({
        firstName: user.firstName,
        companyName: user.company!.name,
        planNames,
        amount: dto.amount,
        billingCycle: cycle,
        nextBilling,
        reference: dto.reference,
      }),
      ...(invoicePdfBase64
        ? {
            attachment: {
              filename: `Invoice-INV-${String(invoiceNumber).padStart(6, '0')}.pdf`,
              base64Content: invoicePdfBase64,
            },
          }
        : {}),
    });

    await this.mail.sendAdminMail({
      subject: `New Payment Received | ${user.company!.name} (${cycleLabel})`,
      html: AdminPaymentNotificationEmail({
        userFirstName: user.firstName,
        userLastName: user.lastName,
        userEmail: user.email,
        companyName: user.company!.name,
        planNames,
        amount: dto.amount,
        billingCycle: cycle,
        reference: dto.reference,
        paidAt,
      }),
    });

    return { message: 'Payment verified and subscription activated', user: updatedUser };
  }
}