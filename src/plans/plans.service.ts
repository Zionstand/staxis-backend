import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { RevalidateService } from 'src/revalidate/revalidate.service';
import { CreateTrackDto } from './dto/create-track.dto';
import { CreatePlanDto } from './dto/create-plan.dto';
import { CreateBundleDto } from './dto/create-bundle.dto';

// Reusable Prisma include shape for bundles
const BUNDLE_INCLUDE = {
  plans: {
    orderBy: { order: 'asc' as const },
    include: {
      plan: {
        select: {
          id: true,
          name: true,
          price: true,
          isCustom: true,
          paystackMonthlyId: true,
          highlight: true,
          track: { select: { id: true, title: true } },
        },
      },
    },
  },
} as const;

@Injectable()
export class PlansService {
  constructor(
    private prisma: PrismaService,
    @Optional() private readonly revalidate?: RevalidateService,
  ) {}

  private revalidatePlans() {
    this.revalidate?.trigger({
      tags: ['plans', 'solutions'],
      paths: ['/', '/pricing', '/solutions'],
    });
  }

  // ── Public ────────────────────────────────────────────────────────────────

  async getAllTracks() {
    return this.prisma.track.findMany({
      orderBy: { order: 'asc' },
      include: {
        plans: {
          where: { isActive: true },
          orderBy: { order: 'asc' },
        },
        features: {
          orderBy: { order: 'asc' },
          include: {
            values: {
              select: { planId: true, included: true, value: true },
            },
          },
        },
      },
    });
  }

  // ── Track CRUD ─────────────────────────────────────────────────────────────

  async createTrack(dto: CreateTrackDto) {
    const track = await this.prisma.track.create({ data: dto });
    this.revalidatePlans();
    return { track, message: 'Track created' };
  }

  async updateTrack(trackId: string, dto: Partial<CreateTrackDto>) {
    const track = await this.prisma.track.update({
      where: { id: trackId },
      data: dto,
    });
    this.revalidatePlans();
    return { track, message: 'Track updated' };
  }

  async deleteTrack(trackId: string) {
    const plans = await this.prisma.plan.count({ where: { trackId } });
    if (plans > 0) {
      throw new BadRequestException(
        'Delete or deactivate all plans in this track first',
      );
    }
    await this.prisma.track.delete({ where: { id: trackId } });
    this.revalidatePlans();
    return { message: 'Track deleted' };
  }

  // ── Plan CRUD ──────────────────────────────────────────────────────────────

  async createPlan(trackId: string, dto: CreatePlanDto) {
    const track = await this.prisma.track.findUnique({
      where: { id: trackId },
    });
    if (!track) throw new NotFoundException('Track not found');

    // Auto-create a feature value row for every existing feature in this track
    const existingFeatures = await this.prisma.trackFeature.findMany({
      where: { trackId },
      select: { id: true },
    });

    const { price, ...rest } = dto;
    const plan = await this.prisma.plan.create({
      data: {
        ...rest,
        price: price ?? 0,
        trackId,
        featureValues: {
          create: existingFeatures.map((f) => ({
            featureId: f.id,
            included: false,
          })),
        },
      },
    });
    this.revalidatePlans();
    return { plan, message: 'Plan created' };
  }

  async updatePlan(planId: string, dto: Partial<CreatePlanDto>) {
    const { price, ...rest } = dto;
    const plan = await this.prisma.plan.update({
      where: { id: planId },
      data: { ...rest, ...(price !== undefined ? { price } : {}) },
    });
    this.revalidatePlans();
    return { plan, message: 'Plan updated' };
  }

  async deletePlan(planId: string) {
    // Soft delete — preserve references from company.selectedPlans
    const plan = await this.prisma.plan.update({
      where: { id: planId },
      data: { isActive: false },
    });
    this.revalidatePlans();
    return { plan, message: 'Plan deactivated' };
  }

  // ── Bundles ────────────────────────────────────────────────────────────────

  async getAllBundles() {
    return this.prisma.bundle.findMany({
      where: { isActive: true },
      orderBy: { order: 'asc' },
      include: BUNDLE_INCLUDE,
    });
  }

  async getAllBundlesAdmin() {
    return this.prisma.bundle.findMany({
      orderBy: { order: 'asc' },
      include: BUNDLE_INCLUDE,
    });
  }

  async createBundle(dto: CreateBundleDto) {
    const { planIds, ...rest } = dto;

    const validCount = await this.prisma.plan.count({
      where: { id: { in: planIds }, isActive: true },
    });
    if (validCount !== planIds.length) {
      throw new BadRequestException(
        'One or more plan IDs are invalid or inactive',
      );
    }

    const bundle = await this.prisma.bundle.create({
      data: {
        ...rest,
        plans: {
          create: planIds.map((planId, i) => ({ planId, order: i })),
        },
      },
      include: BUNDLE_INCLUDE,
    });
    this.revalidatePlans();
    return { bundle, message: 'Bundle created' };
  }

  async updateBundle(id: string, dto: Partial<CreateBundleDto>) {
    const { planIds, ...rest } = dto;

    const bundle = await this.prisma.$transaction(async (tx) => {
      await tx.bundle.update({ where: { id }, data: rest });

      if (planIds && planIds.length >= 2) {
        const validCount = await tx.plan.count({
          where: { id: { in: planIds }, isActive: true },
        });
        if (validCount !== planIds.length) {
          throw new BadRequestException(
            'One or more plan IDs are invalid or inactive',
          );
        }
        await tx.bundlePlan.deleteMany({ where: { bundleId: id } });
        await tx.bundlePlan.createMany({
          data: planIds.map((planId, i) => ({
            bundleId: id,
            planId,
            order: i,
          })),
        });
      }

      return tx.bundle.findUnique({ where: { id }, include: BUNDLE_INCLUDE });
    });

    this.revalidatePlans();
    return { bundle, message: 'Bundle updated' };
  }

  async deleteBundle(id: string) {
    // BundlePlan rows cascade-delete via onDelete: Cascade
    await this.prisma.bundle.delete({ where: { id } });
    this.revalidatePlans();
    return { message: 'Bundle deleted' };
  }

  async reorderBundles(items: { id: string; order: number }[]) {
    await Promise.all(
      items.map(({ id, order }) =>
        this.prisma.bundle.update({ where: { id }, data: { order } }),
      ),
    );
    this.revalidatePlans();
    return { message: 'Bundles reordered' };
  }

  // ── Features ───────────────────────────────────────────────────────────────

  async createFeature(trackId: string, dto: { name: string; order?: number }) {
    // Auto-create a value cell for every active plan in this track
    const plans = await this.prisma.plan.findMany({
      where: { trackId, isActive: true },
      select: { id: true },
    });

    const feature = await this.prisma.trackFeature.create({
      data: {
        trackId,
        name: dto.name,
        order: dto.order ?? 0,
        values: {
          create: plans.map((p) => ({ planId: p.id, included: false })),
        },
      },
      include: {
        values: { select: { planId: true, included: true, value: true } },
      },
    });
    this.revalidatePlans();
    return feature;
  }

  async updateFeature(
    featureId: string,
    dto: { name?: string; order?: number },
  ) {
    const feature = await this.prisma.trackFeature.update({
      where: { id: featureId },
      data: dto,
    });
    this.revalidatePlans();
    return feature;
  }

  async deleteFeature(featureId: string) {
    await this.prisma.trackFeature.delete({ where: { id: featureId } });
    this.revalidatePlans();
    return { message: 'Feature deleted' };
  }

  async reorderFeatures(items: { id: string; order: number }[]) {
    await Promise.all(
      items.map(({ id, order }) =>
        this.prisma.trackFeature.update({ where: { id }, data: { order } }),
      ),
    );
    this.revalidatePlans();
    return { message: 'Features reordered' };
  }

  async upsertFeatureValue(
    featureId: string,
    planId: string,
    dto: { included?: boolean; value?: string | null },
  ) {
    const value = await this.prisma.trackFeatureValue.upsert({
      where: { featureId_planId: { featureId, planId } },
      update: { included: dto.included ?? false, value: dto.value ?? null },
      create: {
        featureId,
        planId,
        included: dto.included ?? false,
        value: dto.value ?? null,
      },
    });
    this.revalidatePlans();
    return value;
  }

  // ── Reorder ────────────────────────────────────────────────────────────────

  async reorderTracks(items: { id: string; order: number }[]) {
    await Promise.all(
      items.map(({ id, order }) =>
        this.prisma.track.update({ where: { id }, data: { order } }),
      ),
    );
    this.revalidatePlans();
    return { message: 'Tracks reordered' };
  }

  async reorderPlans(items: { id: string; order: number }[]) {
    await Promise.all(
      items.map(({ id, order }) =>
        this.prisma.plan.update({ where: { id }, data: { order } }),
      ),
    );
    this.revalidatePlans();
    return { message: 'Plans reordered' };
  }
}
