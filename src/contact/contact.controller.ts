import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from 'src/decorators/public.decorator';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { ContactService } from './contact.service';
import { CreateContactDto } from './dto/create-contact.dto';

// Public contact form. Anyone can reach out (mirrors the public On-Demand
// routes). Spam is handled by rate limiting and the Turnstile check inside the service.
@Public()
@SkipSubscriptionCheck()
@Throttle({ default: { ttl: 60_000, limit: 10 } })
@Controller('contact')
export class ContactController {
  constructor(private readonly contact: ContactService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  submit(@Body() dto: CreateContactDto) {
    return this.contact.submit(dto);
  }
}
