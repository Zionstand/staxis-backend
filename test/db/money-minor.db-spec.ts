import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { Client } from 'pg';
import { PrismaService } from 'src/prisma/prisma.service';
import { connect, reset } from './database';

const MIGRATION = '20261223180000_add_money_minor_columns';
const sql = (name: string) =>
  readFileSync(`prisma/migrations/${name}/migration.sql`, 'utf8');

describe('kobo columns', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = await connect();
  });
  afterAll(() => prisma.onModuleDestroy());
  beforeEach(() => reset(prisma));

  const kobo = () =>
    prisma.$queryRaw<{ priceMinor: bigint; setupFeeMinor: bigint | null }[]>`
      SELECT "priceMinor", "setupFeeMinor" FROM "Plan"
    `;

  it('follows every write, including raw SQL, and stays out of results', async () => {
    const track = await prisma.track.create({
      data: { label: 'IT', color: '#000', title: 'IT', subtitle: 'IT' },
    });
    const plan = await prisma.plan.create({
      data: { name: 'A', price: 1.15, forLabel: 'x', trackId: track.id },
    });
    expect(await kobo()).toEqual([{ priceMinor: 115n, setupFeeMinor: null }]);

    await prisma.plan.updateMany({ data: { price: 90000.5, setupFee: 0.29 } });
    expect(await kobo()).toEqual([
      { priceMinor: 9000050n, setupFeeMinor: 29n },
    ]);

    await prisma.$executeRaw`UPDATE "Plan" SET "price" = 19.99, "setupFee" = NULL`;
    expect(await kobo()).toEqual([{ priceMinor: 1999n, setupFeeMinor: null }]);

    // A BigInt in a result would make JSON responses throw.
    const nested = await prisma.track.findMany({ include: { plans: true } });
    expect(() => JSON.stringify([plan, nested])).not.toThrow();
    expect(nested[0].plans[0]).not.toHaveProperty('priceMinor');
  });

  it('backfills rows that existed before the migration', async () => {
    const name = `staxis_backfill_${randomBytes(6).toString('hex')}`;
    const url = new URL(process.env.DATABASE_URL!);
    const admin = new Client({ connectionString: url.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    url.pathname = `/${name}`;
    const db = new Client({ connectionString: url.toString() });
    try {
      await db.connect();
      const earlier = readdirSync('prisma/migrations')
        .filter((m) => /^\d/.test(m) && m < MIGRATION)
        .sort();
      for (const migration of earlier) await db.query(sql(migration));
      await db.query(`
        INSERT INTO "Company" ("id", "name", "companyID", "slug", "updatedAt")
        VALUES ('c1', 'A', 'A', 'a', now());
        INSERT INTO "Invoice"
          ("id", "companyId", "planNames", "subtotal", "discount", "total")
        VALUES ('i1', 'c1', '{}', 100000.1, 0.07, 100000.03);
      `);

      await db.query(sql(MIGRATION));

      const { rows } = await db.query(
        'SELECT "subtotalMinor", "discountMinor", "totalMinor" FROM "Invoice"',
      );
      expect(rows).toEqual([
        {
          subtotalMinor: '10000010',
          discountMinor: '7',
          totalMinor: '10000003',
        },
      ]);
    } finally {
      await db.end();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    }
  }, 30_000);
});
