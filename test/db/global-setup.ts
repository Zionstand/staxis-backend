import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Creates a throwaway database on a local Postgres, applies the real migrations
 * to it and points DATABASE_URL there. It refuses any remote host, so a stray
 * production URL can never be written to.
 */
export default async function globalSetup(): Promise<void> {
  const server = process.env.TEST_DATABASE_URL;
  if (!server) {
    throw new Error(
      'Set TEST_DATABASE_URL to a local Postgres, e.g. postgresql://postgres:postgres@localhost:5432/postgres',
    );
  }
  const url = new URL(server);
  if (!LOCAL_HOSTS.includes(url.hostname) || url.searchParams.has('host')) {
    throw new Error('TEST_DATABASE_URL must point at a local Postgres');
  }

  const name = `staxis_test_${randomBytes(6).toString('hex')}`;
  const admin = new Client({ connectionString: server });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.toString();
  process.env.TEST_DATABASE_NAME = name;

  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    stdio: 'inherit',
    env: process.env,
  });
}
