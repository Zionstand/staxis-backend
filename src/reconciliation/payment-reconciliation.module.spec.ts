import { Test } from '@nestjs/testing';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { PrismaService } from 'src/prisma/prisma.service';
import { PrismaModule } from 'src/prisma/prisma.module';
import { MailService } from 'src/mail/mail.service';
import { PaymentReconciliationModule } from './payment-reconciliation.module';
import { PaymentReconciliationScheduler } from './payment-reconciliation.scheduler';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentAdminController } from './payment-admin.controller';
import { PaystackWebhookController } from './paystack-webhook.controller';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('expo-server-sdk', () => ({ Expo: class {} }));

describe('payment integration module wiring', () => {
  it('resolves the actual module graph without database or provider calls', async () => {
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test-module-secret';
    try {
      const module = await Test.createTestingModule({
        imports: [
          PrismaModule,
          EventEmitterModule.forRoot(),
          PaymentReconciliationModule,
        ],
      })
        .overrideProvider(PrismaService)
        .useValue({})
        .overrideProvider(MailService)
        .useValue({ sendMail: jest.fn() })
        .compile();
      try {
        expect(module.get(PaymentReconciliationService)).toBeDefined();
        expect(module.get(PaymentReconciliationScheduler)).toBeDefined();
        expect(module.get(PaymentAdminController)).toBeDefined();
        expect(module.get(PaystackWebhookController)).toBeDefined();
      } finally {
        await module.close();
      }
    } finally {
      if (previousSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = previousSecret;
    }
  });
});
