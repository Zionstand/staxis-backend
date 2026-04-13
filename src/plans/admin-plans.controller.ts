import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { PlansService } from './plans.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { CreateTrackDto } from './dto/create-track.dto';
import { CreatePlanDto } from './dto/create-plan.dto';
import { CreateBundleDto } from './dto/create-bundle.dto';

@Controller('admin/plans')
@UseGuards(JwtAuthGuard)
export class AdminPlansController {
  constructor(private plans: PlansService) {}

  // ── Tracks ─────────────────────────────────────────────────────────────────
  @Post('tracks')
  createTrack(@Body() dto: CreateTrackDto) {
    return this.plans.createTrack(dto);
  }

  // Must be before tracks/:id to avoid param collision
  @Patch('tracks/reorder')
  reorderTracks(@Body() body: { items: { id: string; order: number }[] }) {
    return this.plans.reorderTracks(body.items);
  }

  @Patch('tracks/:id')
  updateTrack(@Param('id') id: string, @Body() dto: Partial<CreateTrackDto>) {
    return this.plans.updateTrack(id, dto);
  }

  @Delete('tracks/:id')
  deleteTrack(@Param('id') id: string) {
    return this.plans.deleteTrack(id);
  }

  // ── Bundles ────────────────────────────────────────────────────────────────
  @Get('bundles')
  getAllBundlesAdmin() {
    return this.plans.getAllBundlesAdmin();
  }

  @Post('bundles')
  createBundle(@Body() dto: CreateBundleDto) {
    return this.plans.createBundle(dto);
  }

  @Patch('bundles/reorder')
  reorderBundles(@Body() body: { items: { id: string; order: number }[] }) {
    return this.plans.reorderBundles(body.items);
  }

  @Patch('bundles/:id')
  updateBundle(@Param('id') id: string, @Body() dto: Partial<CreateBundleDto>) {
    return this.plans.updateBundle(id, dto);
  }

  @Delete('bundles/:id')
  deleteBundle(@Param('id') id: string) {
    return this.plans.deleteBundle(id);
  }

  // ── Features ───────────────────────────────────────────────────────────────
  @Post('tracks/:trackId/features')
  createFeature(
    @Param('trackId') trackId: string,
    @Body() dto: { name: string; order?: number },
  ) {
    return this.plans.createFeature(trackId, dto);
  }

  // Must come before features/:featureId to avoid param collision
  @Patch('features/reorder')
  reorderFeatures(@Body() body: { items: { id: string; order: number }[] }) {
    return this.plans.reorderFeatures(body.items);
  }

  @Patch('features/:featureId')
  updateFeature(
    @Param('featureId') featureId: string,
    @Body() dto: { name?: string; order?: number },
  ) {
    return this.plans.updateFeature(featureId, dto);
  }

  @Delete('features/:featureId')
  deleteFeature(@Param('featureId') featureId: string) {
    return this.plans.deleteFeature(featureId);
  }

  @Patch('features/:featureId/values/:planId')
  upsertFeatureValue(
    @Param('featureId') featureId: string,
    @Param('planId') planId: string,
    @Body() dto: { included?: boolean; value?: string | null },
  ) {
    return this.plans.upsertFeatureValue(featureId, planId, dto);
  }

  // ── Plans ──────────────────────────────────────────────────────────────────
  @Post('tracks/:trackId/plans')
  createPlan(@Param('trackId') trackId: string, @Body() dto: CreatePlanDto) {
    return this.plans.createPlan(trackId, dto);
  }

  // Must be before :planId to avoid param collision
  @Patch('reorder')
  reorderPlans(@Body() body: { items: { id: string; order: number }[] }) {
    return this.plans.reorderPlans(body.items);
  }

  @Patch(':planId')
  updatePlan(
    @Param('planId') planId: string,
    @Body() dto: Partial<CreatePlanDto>,
  ) {
    return this.plans.updatePlan(planId, dto);
  }

  @Delete(':planId')
  deletePlan(@Param('planId') planId: string) {
    return this.plans.deletePlan(planId);
  }
}
