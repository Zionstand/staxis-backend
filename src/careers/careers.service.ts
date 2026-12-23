import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import slugify from 'slugify';
import { PrismaService } from 'src/prisma/prisma.service';
import { RevalidateService } from 'src/revalidate/revalidate.service';
import type {
  CreateJobOpeningDto,
  UpdateJobOpeningDto,
} from './dto/job-opening.dto';

// Entries are trimmed and blanks dropped, so a textarea with empty lines saves cleanly.
const clean = (items?: string[]) =>
  items?.map((s) => s.trim()).filter((s) => s.length > 0);

@Injectable()
export class CareersService {
  constructor(
    private prisma: PrismaService,
    @Optional() private readonly revalidate?: RevalidateService,
  ) {}

  private revalidateCareer(slug: string, previousSlug?: string) {
    const tags = ['careers', `career-${slug}`];
    const paths = ['/careers', `/careers/${slug}`];
    if (previousSlug && previousSlug !== slug) {
      tags.push(`career-${previousSlug}`);
      paths.push(`/careers/${previousSlug}`);
    }
    this.revalidate?.trigger({ tags, paths });
  }

  private async uniqueSlug(title: string, excludeId?: string) {
    const base = slugify(title, { lower: true, strict: true }) || 'role';
    let slug = base;
    let n = 1;
    for (;;) {
      const found = await this.prisma.jobOpening.findUnique({
        where: { slug },
      });
      if (!found || found.id === excludeId) return slug;
      slug = `${base}-${n++}`;
    }
  }

  // Shown on the public page: published, and not past its closing date.
  private visible(now = new Date()) {
    return {
      status: 'PUBLISHED',
      OR: [{ closesAt: null }, { closesAt: { gt: now } }],
    };
  }

  // ── Public ─────────────────────────────────────────────────────────────────

  async listPublic() {
    const openings = await this.prisma.jobOpening.findMany({
      where: this.visible(),
      orderBy: { publishedAt: 'desc' },
    });
    return { openings };
  }

  async getPublic(slug: string) {
    const opening = await this.prisma.jobOpening.findFirst({
      where: { slug, ...this.visible() },
    });
    if (!opening) throw new NotFoundException('This role is not open');
    return { opening };
  }

  // ── Admin ──────────────────────────────────────────────────────────────────

  async listAdmin() {
    const openings = await this.prisma.jobOpening.findMany({
      orderBy: { updatedAt: 'desc' },
    });
    return { openings };
  }

  async create(dto: CreateJobOpeningDto) {
    const opening = await this.prisma.jobOpening.create({
      data: {
        title: dto.title.trim(),
        slug: await this.uniqueSlug(dto.title),
        department: dto.department.trim(),
        location: dto.location.trim(),
        workMode: dto.workMode ?? 'ONSITE',
        employmentType: dto.employmentType ?? 'FULL_TIME',
        summary: dto.summary.trim(),
        description: dto.description.trim(),
        responsibilities: clean(dto.responsibilities) ?? [],
        requirements: clean(dto.requirements) ?? [],
        applyEmail: dto.applyEmail?.trim().toLowerCase() || null,
        closesAt: dto.closesAt ? new Date(dto.closesAt) : null,
        status: 'DRAFT',
      },
    });
    this.revalidateCareer(opening.slug);
    return opening;
  }

  private async find(id: string) {
    const opening = await this.prisma.jobOpening.findUnique({ where: { id } });
    if (!opening) throw new NotFoundException('Role not found');
    return opening;
  }

  // The address of a published role keeps working: the slug only changes while it is a draft.
  async update(id: string, dto: UpdateJobOpeningDto) {
    const current = await this.find(id);
    const retitled =
      dto.title !== undefined &&
      dto.title.trim() !== current.title &&
      current.status === 'DRAFT';
    const updated = await this.prisma.jobOpening.update({
      where: { id },
      data: {
        ...(dto.title !== undefined && { title: dto.title.trim() }),
        ...(retitled && { slug: await this.uniqueSlug(dto.title!, id) }),
        ...(dto.department !== undefined && {
          department: dto.department.trim(),
        }),
        ...(dto.location !== undefined && { location: dto.location.trim() }),
        ...(dto.workMode !== undefined && { workMode: dto.workMode }),
        ...(dto.employmentType !== undefined && {
          employmentType: dto.employmentType,
        }),
        ...(dto.summary !== undefined && { summary: dto.summary.trim() }),
        ...(dto.description !== undefined && {
          description: dto.description.trim(),
        }),
        ...(dto.responsibilities !== undefined && {
          responsibilities: clean(dto.responsibilities),
        }),
        ...(dto.requirements !== undefined && {
          requirements: clean(dto.requirements),
        }),
        ...(dto.applyEmail !== undefined && {
          applyEmail: dto.applyEmail?.trim().toLowerCase() || null,
        }),
        ...(dto.closesAt !== undefined && {
          closesAt: dto.closesAt ? new Date(dto.closesAt) : null,
        }),
      },
    });
    this.revalidateCareer(updated.slug, current.slug);
    return updated;
  }

  async publish(id: string) {
    const current = await this.find(id);
    const updated = await this.prisma.jobOpening.update({
      where: { id },
      data: {
        status: 'PUBLISHED',
        publishedAt: current.publishedAt ?? new Date(),
      },
    });
    this.revalidateCareer(updated.slug);
    return updated;
  }

  async unpublish(id: string) {
    await this.find(id);
    const updated = await this.prisma.jobOpening.update({
      where: { id },
      data: { status: 'DRAFT' },
    });
    this.revalidateCareer(updated.slug);
    return updated;
  }

  async close(id: string) {
    await this.find(id);
    const updated = await this.prisma.jobOpening.update({
      where: { id },
      data: { status: 'CLOSED' },
    });
    this.revalidateCareer(updated.slug);
    return updated;
  }

  async remove(id: string) {
    const current = await this.find(id);
    await this.prisma.jobOpening.delete({ where: { id } });
    this.revalidateCareer(current.slug);
  }
}
