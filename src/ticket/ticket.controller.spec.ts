import { ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { TicketController } from './ticket.controller';
import { TicketService } from './ticket.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { SubscriptionGuard } from 'src/guards/subscription.guard';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));

describe('TicketController route precedence', () => {
  const ticketService = {
    getUserOpenTicketsCount: jest.fn(),
    getUserTicketDetail: jest.fn(),
  };

  let app: import('@nestjs/common').INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TicketController],
      providers: [{ provide: TicketService, useValue: ticketService }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          const req = ctx.switchToHttp().getRequest<{
            user?: { id: string; role: string };
          }>();
          req.user = { id: 'user-42', role: 'CLIENT' };
          return true;
        },
      })
      .overrideGuard(SubscriptionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => jest.resetAllMocks());

  it('routes GET /tickets/my/open-count to getUserOpenTicketsCount and NOT my/:id', async () => {
    ticketService.getUserOpenTicketsCount.mockResolvedValue({ count: 3 });

    const server = app.getHttpServer() as Parameters<typeof request>[0];
    const res = await request(server).get('/tickets/my/open-count').expect(200);

    expect(res.body).toEqual({ count: 3 });
    expect(ticketService.getUserOpenTicketsCount).toHaveBeenCalledWith(
      'user-42',
    );
    expect(ticketService.getUserTicketDetail).not.toHaveBeenCalled();
  });

  it('still routes GET /tickets/my/:id to getUserTicketDetail for ticket IDs', async () => {
    ticketService.getUserTicketDetail.mockResolvedValue({ id: 'ticket-99' });

    const server = app.getHttpServer() as Parameters<typeof request>[0];
    const res = await request(server).get('/tickets/my/ticket-99').expect(200);

    expect(res.body).toEqual({ id: 'ticket-99' });
    expect(ticketService.getUserTicketDetail).toHaveBeenCalledWith(
      'user-42',
      'ticket-99',
    );
  });
});
