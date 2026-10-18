import type { NestExpressApplication } from '@nestjs/platform-express';

export function configureRequestBody(app: NestExpressApplication) {
  // Nest preserves raw bytes for signature verification while honoring the existing limit.
  app.useBodyParser('json', { limit: '10mb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '10mb' });
}
