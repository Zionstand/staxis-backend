import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { UploadModule } from './upload/upload.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { PaymentModule } from './payment/payment.module';
import { UserModule } from './user/user.module';
import { AdminModule } from './admin/admin.module';
import { PlansModule } from './plans/plans.module';
import { SeoModule } from './seo/seo.module';
import { SolutionModule } from './solution/solution.module';
import { MailModule } from './mail/mail.module';
import { BroadcastModule } from './broadcast/broadcast.module';
import { HolidayModule } from './holiday/holiday.module';
import { DataRightsModule } from './data-rights/data-rights.module';
import { CareersModule } from './careers/careers.module';
import { BlogModule } from './blog/blog.module';
import { AuditModule } from './audit/audit.module';
import { TicketModule } from './ticket/ticket.module';
import { InvoiceModule } from './invoice/invoice.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { ReengagementModule } from './reengagement/reengagement.module';
import { NotificationModule } from './notification/notification.module';
import { OndemandModule } from './ondemand/ondemand.module';
import { ContactModule } from './contact/contact.module';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { SubscriptionGuard } from './guards/subscription.guard';
import { PaymentReconciliationModule } from './reconciliation/payment-reconciliation.module';
import { PortalModule } from './portal/portal.module';

@Module({
  imports: [
    PrismaModule,
    MailModule,
    AuthModule,
    UploadModule,
    OnboardingModule,
    PaymentModule,
    UserModule,
    AdminModule,
    PlansModule,
    SeoModule,
    SolutionModule,
    BroadcastModule,
    HolidayModule,
    DataRightsModule,
    BlogModule,
    CareersModule,
    AuditModule,
    TicketModule,
    InvoiceModule,
    SchedulerModule,
    ReengagementModule,
    NotificationModule,
    OndemandModule,
    ContactModule,
    PaymentReconciliationModule,
    PortalModule,
    EventEmitterModule.forRoot(),
  ],
  controllers: [AppController],
  providers: [AppService, { provide: APP_GUARD, useClass: SubscriptionGuard }],
})
export class AppModule {}
