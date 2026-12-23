import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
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
  return { adapter: new PrismaPg(pool), pool };
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly pool: Pool;

  constructor() {
    const { adapter, pool } = buildAdapter();
    super({
      adapter,
      log: ['error', 'warn'],
    });
    this.pool = pool;
  }

  async onModuleInit() {
    await this.$connect();
    // Warm up the Neon compute endpoint on startup to avoid cold-start errors
    // on the first user request.
    await this.$queryRaw`SELECT 1`.catch(() => {});
  }

  async onModuleDestroy() {
    await this.$disconnect();
    await this.pool.end();
  }
}
