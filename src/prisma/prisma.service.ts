import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from 'generated/prisma/client';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { OMIT_UNREAD_MINOR_COLUMNS } from './money-columns';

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
      omit: OMIT_UNREAD_MINOR_COLUMNS,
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
