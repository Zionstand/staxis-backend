import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CareersService } from './careers.service';
import {
  CreateJobOpeningDto,
  UpdateJobOpeningDto,
} from './dto/job-opening.dto';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

type Row = Record<string, unknown> & { id: string; slug: string };

function build(seed: Row[] = []) {
  const rows = [...seed];
  const prisma = {
    jobOpening: {
      findUnique: jest.fn((a: { where: { id?: string; slug?: string } }) =>
        Promise.resolve(
          rows.find((r) =>
            a.where.id ? r.id === a.where.id : r.slug === a.where.slug,
          ) ?? null,
        ),
      ),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn((a: { data: Record<string, unknown> }) => {
        const row = { id: `j${rows.length + 1}`, ...a.data } as Row;
        rows.push(row);
        return Promise.resolve(row);
      }),
      update: jest.fn(
        (a: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = rows.find((r) => r.id === a.where.id)!;
          Object.assign(row, a.data);
          return Promise.resolve(row);
        },
      ),
      delete: jest.fn((a: { where: { id: string } }) => {
        rows.splice(
          rows.findIndex((r) => r.id === a.where.id),
          1,
        );
        return Promise.resolve({});
      }),
    },
  };
  return { service: new CareersService(prisma as never), prisma, rows };
}

const input = (
  over: Partial<CreateJobOpeningDto> = {},
): CreateJobOpeningDto => ({
  title: ' Infrastructure Engineer ',
  department: 'Engineering',
  location: 'Lagos',
  summary: 'Keep client systems reliable.',
  description: 'You will run managed IT for Nigerian businesses.',
  responsibilities: ['  Monitor systems ', '', '   '],
  requirements: ['3 years of experience'],
  applyEmail: 'Jobs@Staxis.ng',
  ...over,
});

describe('CareersService', () => {
  it('creates a draft with a slug, trimmed lists and a lowercase apply address', async () => {
    const { service } = build();
    const job = await service.create(input());
    expect(job).toMatchObject({
      title: 'Infrastructure Engineer',
      slug: 'infrastructure-engineer',
      status: 'DRAFT',
      workMode: 'ONSITE',
      employmentType: 'FULL_TIME',
      responsibilities: ['Monitor systems'],
      applyEmail: 'jobs@staxis.ng',
      closesAt: null,
    });
  });

  it('gives a second role with the same title its own address', async () => {
    const { service } = build();
    await service.create(input());
    const second = await service.create(input());
    expect(second.slug).toBe('infrastructure-engineer-1');
  });

  it('follows a title change while it is a draft, but never moves a published address', async () => {
    const { service } = build();
    const job = await service.create(input());
    const renamed = await service.update(job.id, { title: 'Systems Engineer' });
    expect(renamed.slug).toBe('systems-engineer');

    await service.publish(job.id);
    const again = await service.update(job.id, { title: 'Platform Engineer' });
    expect(again.title).toBe('Platform Engineer');
    expect(again.slug).toBe('systems-engineer');
  });

  it('keeps the first publish date when republished', async () => {
    const { service } = build();
    const job = await service.create(input());
    const first = await service.publish(job.id);
    await service.unpublish(job.id);
    const second = await service.publish(job.id);
    expect(second.publishedAt).toEqual(first.publishedAt);
    expect(second.status).toBe('PUBLISHED');
  });

  it('clears the closing date and apply address when sent null', async () => {
    const { service } = build();
    const job = await service.create(input({ closesAt: '2027-01-31' }));
    expect(job.closesAt).toEqual(new Date('2027-01-31'));
    const cleared = await service.update(job.id, {
      closesAt: null,
      applyEmail: null,
    });
    expect(cleared.closesAt).toBeNull();
    expect(cleared.applyEmail).toBeNull();
  });

  it('closes a role and deletes one', async () => {
    const { service, rows } = build();
    const job = await service.create(input());
    expect((await service.close(job.id)).status).toBe('CLOSED');
    await service.remove(job.id);
    expect(rows).toHaveLength(0);
    await expect(service.close(job.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('lists only published roles that have not passed their closing date', async () => {
    const { service, prisma } = build();
    await service.listPublic();
    const where = (
      prisma.jobOpening.findMany.mock.calls as unknown[][]
    )[0][0] as {
      where: {
        status: string;
        OR: [{ closesAt: null }, { closesAt: { gt: Date } }];
      };
    };
    expect(where.where.status).toBe('PUBLISHED');
    expect(where.where.OR[0]).toEqual({ closesAt: null });
    expect(where.where.OR[1].closesAt.gt).toBeInstanceOf(Date);
  });

  it('answers 404 for a role that is not open', async () => {
    const { service } = build();
    await expect(service.getPublic('nothing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('job opening validation', () => {
  const check = async (cls: new () => object, body: object) =>
    (await validate(plainToInstance(cls, body))).map((e) => e.property);

  it('accepts a complete role', async () => {
    expect(await check(CreateJobOpeningDto, input())).toEqual([]);
  });

  it('rejects a bad work mode, apply address, closing date and long lists', async () => {
    const bad = await check(CreateJobOpeningDto, {
      ...input(),
      workMode: 'ON_MARS',
      applyEmail: 'not-an-email',
      closesAt: 'soon',
      requirements: Array.from({ length: 21 }, (_, i) => `item ${i}`),
    });
    expect(bad.sort()).toEqual([
      'applyEmail',
      'closesAt',
      'requirements',
      'workMode',
    ]);
  });

  it('lets an update send just one field, or null to clear', async () => {
    expect(
      await check(UpdateJobOpeningDto, {
        summary: 'A new short summary here.',
      }),
    ).toEqual([]);
    expect(
      await check(UpdateJobOpeningDto, { closesAt: null, applyEmail: null }),
    ).toEqual([]);
  });
});
