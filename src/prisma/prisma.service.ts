import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from 'generated/prisma/client';

function buildAdapter() {
  const url = process.env.DATABASE_URL ?? '';

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Pool } = require('pg');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PrismaPg } = require('@prisma/adapter-pg');
  const pool = new Pool({ connectionString: url });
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
