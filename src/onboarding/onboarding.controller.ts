import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { OnboardingService } from './onboarding.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { CreateCompanyDto } from './dto/create-company.dto';
import { SelectPlansDto } from './dto/select-plans.dto';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';

// Onboarding happens before any payment — the company is created as ACTIVE but
// unpaid, so the subscription gate must never block these routes.
@SkipSubscriptionCheck()
@UseGuards(JwtAuthGuard)
@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly onboardingService: OnboardingService) {}

  @Post('profile')
  @HttpCode(HttpStatus.OK)
  async updateProfile(
    @Request() req: AuthenticatedRequest,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.onboardingService.updateProfile(req.user.id, dto);
  }

  @Post('company')
  @HttpCode(HttpStatus.OK)
  async createCompany(
    @Request() req: AuthenticatedRequest,
    @Body() dto: CreateCompanyDto,
  ) {
    return this.onboardingService.createCompany(req.user.id, dto);
  }

  @Post('plan')
  @HttpCode(HttpStatus.OK)
  async selectPlans(
    @Request() req: AuthenticatedRequest,
    @Body() dto: SelectPlansDto,
  ) {
    return this.onboardingService.selectPlans(req.user.id, dto);
  }

  @Post('trial')
  @HttpCode(HttpStatus.OK)
  async startTrial(
    @Request() req: AuthenticatedRequest,
    @Body() dto: SelectPlansDto,
  ) {
    return this.onboardingService.startTrial(req.user.id, dto);
  }

  @Patch('complete')
  @HttpCode(HttpStatus.OK)
  async completeOnboarding(@Request() req: AuthenticatedRequest) {
    return this.onboardingService.completeOnboarding(req.user.id);
  }
}
