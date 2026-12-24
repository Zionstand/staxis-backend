import { OndemandService } from 'src/ondemand/ondemand.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { connect, reset } from './database';

// The push SDK is ESM-only and Jest cannot load it; no notification is sent here.
jest.mock('src/notification/notification.service', () => ({
  NotificationService: class {},
}));

describe('service catalogue reads kobo', () => {
  let prisma: PrismaService;
  let service: OndemandService;

  beforeAll(async () => {
    prisma = await connect();
    service = new OndemandService(prisma, {} as never, {} as never);
  });
  afterAll(() => prisma.onModuleDestroy());
  beforeEach(() => reset(prisma));

  it('returns naira numbers taken from the kobo columns', async () => {
    await prisma.serviceCategory.create({
      data: {
        name: 'IT',
        slug: 'it',
        hourlyRate: 15000,
        tasks: {
          create: [
            { name: 'Fixed', fixedPrice: 35000.5, order: 1 },
            { name: 'Hourly', pricingType: 'HOURLY', order: 2 },
          ],
        },
      },
    });
    // Make the two columns disagree to show which one is read.
    await prisma.$transaction([
      prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
      prisma.$executeRaw`UPDATE "ServiceCategory" SET "hourlyRate" = 1`,
      prisma.$executeRaw`UPDATE "ServiceTask" SET "fixedPrice" = 1 WHERE "fixedPrice" IS NOT NULL`,
    ]);

    for (const read of [
      await service.getCatalogue(),
      await service.getFullCatalogue(),
    ]) {
      expect(read[0].hourlyRate).toBe(15000);
      expect(read[0].tasks.map((t) => t.fixedPrice)).toEqual([35000.5, null]);
      expect(read[0]).not.toHaveProperty('hourlyRateMinor');
      expect(read[0].tasks[0]).not.toHaveProperty('fixedPriceMinor');
      expect(() => JSON.stringify(read)).not.toThrow();
    }
  });
});
