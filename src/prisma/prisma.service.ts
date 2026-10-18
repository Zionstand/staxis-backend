import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from 'generated/prisma/client';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';

function buildAdapter() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (
    url.searchParams.get('sslmode') === 'require' ||
    url.searchParams.get('sslmode') === 'prefer'
  ) {
    url.searchParams.set('sslmode', 'verify-full');
  }

  const pool = new Pool({ connectionString: url.toString() });
  return new PrismaPg(pool);
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit {
  constructor() {
    super({
      adapter: buildAdapter(),
      log: ['error', 'warn'],
    });
  }

  async onModuleInit() {
    await this.$connect();
    // Warm up the Neon compute endpoint on startup to avoid cold-start errors
    // on the first user request.
    await this.$queryRaw`SELECT 1`.catch(() => {});
  }
}
