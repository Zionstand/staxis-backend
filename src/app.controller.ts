import { Controller, Get } from '@nestjs/common';
import { Public } from './decorators/public.decorator';
import { SkipSubscriptionCheck } from './decorators/skip-subscription.decorator';
import { AppService } from './app.service';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  // For Render's health check and uptime monitors. It never touches the database, so calling it
  // every few seconds cannot keep a scale-to-zero database awake.
  @Public()
  @SkipSubscriptionCheck()
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
