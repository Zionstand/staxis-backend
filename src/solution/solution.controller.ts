import { Controller, Get, Param } from '@nestjs/common';
import { SolutionService } from './solution.service';

// Public — the marketing /solutions/:slug pages read this unauthenticated.
// No guards, matching SeoController. SubscriptionGuard is a no-op here because
// req.user is never populated on these routes.
//
// Read-only by design: everything served here is derived from the plan
// catalogue, so it is edited through /admin/plans, not through this module.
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
