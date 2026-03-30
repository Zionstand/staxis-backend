import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateTrackDto } from './dto/create-track.dto';
import { CreatePlanDto } from './dto/create-plan.dto';

@Injectable()
export class PlansService {
  constructor(private prisma: PrismaService) {}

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
    return { track, message: 'Track created' };
  }

  async updateTrack(trackId: string, dto: Partial<CreateTrackDto>) {
    const track = await this.prisma.track.update({
      where: { id: trackId },
      data: dto,
    });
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
    return { message: 'Track deleted' };
  }

  // ── Plan CRUD ──────────────────────────────────────────────────────────────

  async createPlan(trackId: string, dto: CreatePlanDto) {
    const track = await this.prisma.track.findUnique({ where: { id: trackId } });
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
          create: existingFeatures.map((f) => ({ featureId: f.id, included: false })),
        },
      },
    });
    return { plan, message: 'Plan created' };
  }

  async updatePlan(planId: string, dto: Partial<CreatePlanDto>) {
    const { price, ...rest } = dto;
    const plan = await this.prisma.plan.update({
      where: { id: planId },
      data: { ...rest, ...(price !== undefined ? { price } : {}) },
    });
    return { plan, message: 'Plan updated' };
  }

  async deletePlan(planId: string) {
    // Soft delete — preserve references from company.selectedPlans
    const plan = await this.prisma.plan.update({
      where: { id: planId },
      data: { isActive: false },
    });
    return { plan, message: 'Plan deactivated' };
  }

  // ── Bundles ────────────────────────────────────────────────────────────────

  async getAllBundles() {
    return this.prisma.bundle.findMany({
      where: { isActive: true },
      orderBy: { order: 'asc' },
      include: {
        plan1: { include: { track: { select: { id: true, title: true } } } },
        plan2: { include: { track: { select: { id: true, title: true } } } },
      },
    });
  }

  async getAllBundlesAdmin() {
    return this.prisma.bundle.findMany({
      orderBy: { order: 'asc' },
      include: {
        plan1: { include: { track: { select: { id: true, title: true } } } },
        plan2: { include: { track: { select: { id: true, title: true } } } },
      },
    });
  }

  async createBundle(dto: {
    name: string;
    description?: string;
    groupLabel: string;
    groupTitle: string;
    groupDesc?: string;
    plan1Id: string;
    plan2Id: string;
    bundlePrice: number;
    highlight?: boolean;
    order?: number;
  }) {
    const bundle = await this.prisma.bundle.create({ data: dto });
    return { bundle, message: 'Bundle created' };
  }

  async updateBundle(id: string, dto: Partial<{
    name: string;
    description: string | null;
    groupLabel: string;
    groupTitle: string;
    groupDesc: string | null;
    plan1Id: string;
    plan2Id: string;
    bundlePrice: number;
    highlight: boolean;
    order: number;
    isActive: boolean;
  }>) {
    const bundle = await this.prisma.bundle.update({ where: { id }, data: dto });
    return { bundle, message: 'Bundle updated' };
  }

  async deleteBundle(id: string) {
    await this.prisma.bundle.delete({ where: { id } });
    return { message: 'Bundle deleted' };
  }

  async reorderBundles(items: { id: string; order: number }[]) {
    await Promise.all(
      items.map(({ id, order }) =>
        this.prisma.bundle.update({ where: { id }, data: { order } }),
      ),
    );
    return { message: 'Bundles reordered' };
  }

  // ── Features ───────────────────────────────────────────────────────────────

  async createFeature(trackId: string, dto: { name: string; order?: number }) {
    // Auto-create a value cell for every active plan in this track
    const plans = await this.prisma.plan.findMany({
      where: { trackId, isActive: true },
      select: { id: true },
    });

    return this.prisma.trackFeature.create({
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
  }

  async updateFeature(featureId: string, dto: { name?: string; order?: number }) {
    return this.prisma.trackFeature.update({
      where: { id: featureId },
      data: dto,
    });
  }

  async deleteFeature(featureId: string) {
    await this.prisma.trackFeature.delete({ where: { id: featureId } });
    return { message: 'Feature deleted' };
  }

  async reorderFeatures(items: { id: string; order: number }[]) {
    await Promise.all(
      items.map(({ id, order }) =>
        this.prisma.trackFeature.update({ where: { id }, data: { order } }),
      ),
    );
    return { message: 'Features reordered' };
  }

  async upsertFeatureValue(
    featureId: string,
    planId: string,
    dto: { included?: boolean; value?: string | null },
  ) {
    return this.prisma.trackFeatureValue.upsert({
      where: { featureId_planId: { featureId, planId } },
      update: { included: dto.included ?? false, value: dto.value ?? null },
      create: {
        featureId,
        planId,
        included: dto.included ?? false,
        value: dto.value ?? null,
      },
    });
  }

  // ── Reorder ────────────────────────────────────────────────────────────────

  async reorderTracks(items: { id: string; order: number }[]) {
    await Promise.all(
      items.map(({ id, order }) =>
        this.prisma.track.update({ where: { id }, data: { order } }),
      ),
    );
    return { message: 'Tracks reordered' };
  }

  async reorderPlans(items: { id: string; order: number }[]) {
    await Promise.all(
      items.map(({ id, order }) =>
        this.prisma.plan.update({ where: { id }, data: { order } }),
      ),
    );
    return { message: 'Plans reordered' };
  }
}
