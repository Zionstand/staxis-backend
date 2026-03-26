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

@Injectable()
export class PaymentService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private invoiceService: InvoiceService,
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

    // 4. Update company subscription details
    await this.prisma.company.update({
      where: { id: user.companyId },
      data: {
        status: 'ACTIVE',
        paymentVerified: true,
        nextBilling,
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

    // 5. Resolve plan IDs to names + prices for the invoice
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

    // 6. Mark onboarding complete and fetch updated user for response
    const updatedUser = await this.prisma.user.update({
      where: { id: userId },
      data: { onboardingCompleted: true },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        otherName: true,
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
        adminPosition: true,
        onboardingCompleted: true,
      },
    });

    // 7. Generate invoice record + PDF, then send emails (non-blocking)
    const paidAt = new Date();
    const subtotal = dto.amount + (dto.discountAmount ?? 0);

    // Create Invoice record and build PDF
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
      // Invoice generation must not block payment confirmation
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
