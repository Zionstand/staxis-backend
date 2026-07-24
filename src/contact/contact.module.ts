import { Module } from '@nestjs/common';
import { AuthModule } from 'src/auth/auth.module';
import { ContactService } from './contact.service';
import { ContactController } from './contact.controller';
import { AdminContactController } from './admin-contact.controller';

// MailModule is @Global and EventEmitter2 comes from the global EventEmitterModule,
// so only AuthModule (for JwtAuthGuard/PositionGuard) needs importing here.
@Module({
  imports: [AuthModule],
  controllers: [ContactController, AdminContactController],
  providers: [ContactService],
})
export class ContactModule {}
