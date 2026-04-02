import { Module } from '@nestjs/common';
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
import { MailModule } from './mail/mail.module';
import { BroadcastModule } from './broadcast/broadcast.module';
import { BlogModule } from './blog/blog.module';
import { AuditModule } from './audit/audit.module';
import { TicketModule } from './ticket/ticket.module';
import { InvoiceModule } from './invoice/invoice.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { NotificationModule } from './notification/notification.module';
import { EventEmitterModule } from '@nestjs/event-emitter';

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
    BroadcastModule,
    BlogModule,
    AuditModule,
    TicketModule,
    InvoiceModule,
    SchedulerModule,
    NotificationModule,
    EventEmitterModule.forRoot(),
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
