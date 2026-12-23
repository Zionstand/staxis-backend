import { Controller, Get, Param } from '@nestjs/common';
import { Public } from 'src/decorators/public.decorator';
import { SolutionService } from './solution.service';

// Public — the marketing /solutions/:slug pages read this unauthenticated.
// Read-only by design: everything served here is derived from the plan
// catalogue, so it is edited through /admin/plans, not through this module.
@Public()
@Controller('solutions')
export class SolutionController {
  constructor(private solutions: SolutionService) {}

  @Get()
  list() {
    return this.solutions.listSlugs();
  }

  @Get(':slug')
  getBySlug(@Param('slug') slug: string) {
    return this.solutions.getBySlug(slug);
  }
}
