import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from 'generated/prisma/client';

function buildAdapter() {
  const url = process.env.DATABASE_URL ?? '';

  if (url.includes('neon.tech')) {
    // Neon cloud — use WebSocket adapter to avoid idle connection drops
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ws = require('ws');
    const { neonConfig, Pool } = require('@neondatabase/serverless');
    const { PrismaNeon } = require('@prisma/adapter-neon');
    neonConfig.webSocketConstructor = ws;
    const pool = new Pool({ connectionString: url });
    return new PrismaNeon(pool);
  }

  // Standard PostgreSQL (local Docker, RDS, etc.) — use pg Pool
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
