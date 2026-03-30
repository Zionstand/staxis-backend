import { Controller, Get } from '@nestjs/common';
import { PlansService } from './plans.service';

@Controller('plans')
export class PlansController {
  constructor(private plans: PlansService) {}

  @Get()
  getAll() {
    return this.plans.getAllTracks();
  }
}

@Controller('bundles')
export class BundlesController {
  constructor(private plans: PlansService) {}

  @Get()
  getAll() {
    return this.plans.getAllBundles();
  }
}
