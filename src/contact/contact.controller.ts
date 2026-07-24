import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ContactService } from './contact.service';
import { CreateContactDto } from './dto/create-contact.dto';

// Public contact form. No guard — anyone can reach out (mirrors the public
// On-Demand routes). Spam is handled by the Turnstile check inside the service.
@Controller('contact')
export class ContactController {
  constructor(private readonly contact: ContactService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  submit(@Body() dto: CreateContactDto) {
    return this.contact.submit(dto);
  }
}
