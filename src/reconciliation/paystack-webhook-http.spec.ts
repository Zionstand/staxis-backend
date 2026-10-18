import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { configureRequestBody } from 'src/config/request-body';
import { PaystackWebhookController } from './paystack-webhook.controller';
import { PaystackWebhookService } from './paystack-webhook.service';

describe('webhook HTTP raw body configuration', () => {
  it('preserves exact signed bytes through the application JSON parser', async () => {
    const accept = jest.fn((raw: Buffer, signature: string) => ({
      body: raw.toString('utf8'),
      signature,
    }));
    const module = await Test.createTestingModule({
      controllers: [PaystackWebhookController],
      providers: [{ provide: PaystackWebhookService, useValue: { accept } }],
    }).compile();
    const app = module.createNestApplication<NestExpressApplication>({
      rawBody: true,
    });
    configureRequestBody(app);
    await app.init();
    try {
      const raw =
        '{ "event" : "charge.success", "data" : { "reference" : "ours" } }';
      const response = await request(
        app.getHttpServer() as Parameters<typeof request>[0],
      )
        .post('/payment/webhook')
        .set('Content-Type', 'application/json')
        .set('x-paystack-signature', 'signed')
        .send(raw)
        .expect(200);
      expect(response.body).toEqual({ body: raw, signature: 'signed' });
    } finally {
      await app.close();
    }
  });
});
