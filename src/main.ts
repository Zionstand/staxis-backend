import * as dotenv from 'dotenv';
import * as path from 'path';
// Resolve .env relative to this file so the server works regardless of CWD
// (e.g. started from the repo root vs the backend/ directory)
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
import './instrument';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { configureRequestBody } from 'src/config/request-body';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });

  // Empty by default. Trust only the actual reverse proxy addresses/CIDRs;
  // blanket trust lets callers forge IPs and evade authentication limits.
  const trustedProxies = (process.env.TRUSTED_PROXY_CIDRS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (trustedProxies.length) app.set('trust proxy', trustedProxies);

  // Increase request body size limit
  configureRequestBody(app);

  app.use(helmet());

  const allowedOrigins = (process.env.FRONTEND_URL ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  const isProd = process.env.NODE_ENV === 'production';

  // In development, allow localhost, 127.0.0.1 and private LAN IPs on any port
  // so Expo Go on a physical device (e.g. http://192.168.1.250:8081) works
  // without hardcoding an IP that changes between networks.
  const devOriginPattern =
    /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$/;

  app.enableCors({
    origin: (origin, callback) => {
      // Allow server-to-server / SSR / native requests (no origin header)
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      if (!isProd && devOriginPattern.test(origin)) {
        return callback(null, true);
      }
      callback(new Error(`CORS: origin ${origin} is not allowed`));
    },
    credentials: true,
  });

  app.use(cookieParser());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // await app.listen(process.env.PORT ?? 8000);
  await app.listen(process.env.PORT || 10000, '0.0.0.0');
}
void bootstrap();
