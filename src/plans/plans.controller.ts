import { Controller, Get } from '@nestjs/common';
import { Public } from 'src/decorators/public.decorator';
import { PlansService } from './plans.service';

@Public()
@Controller('plans')
export class PlansController {
  constructor(private plans: PlansService) {}

  @Get()
  getAll() {
    return this.plans.getAllTracks();
  }
}

@Public()
@Controller('bundles')
export class BundlesController {
  constructor(private plans: PlansService) {}

  @Get()
  getAll() {
    return this.plans.getAllBundles();
  }
}
