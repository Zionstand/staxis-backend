import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { InvoiceService } from 'src/invoice/invoice.service';
import { MailService } from 'src/mail/mail.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { PaymentModule } from './payment.module';
import { PaymentService } from './payment.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));
jest.mock('src/invoice/invoice.service', () => ({ InvoiceService: class {} }));

it('resolves every payment provider from the module', async () => {
  const providers = Reflect.getMetadata('providers', PaymentModule) as [];
  const module = await Test.createTestingModule({
    providers: [
      ...providers,
      { provide: PrismaService, useValue: {} },
      { provide: MailService, useValue: {} },
      { provide: InvoiceService, useValue: {} },
      { provide: EventEmitter2, useValue: {} },
    ],
  }).compile();
  expect(module.get(PaymentService)).toBeInstanceOf(PaymentService);
});
