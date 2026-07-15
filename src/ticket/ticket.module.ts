import { Module } from '@nestjs/common';
import { TicketController } from './ticket.controller';
import { TicketService } from './ticket.service';
import { AuthModule } from 'src/auth/auth.module';
import { SubscriptionGuard } from 'src/guards/subscription.guard';

@Module({
  imports: [AuthModule],
  controllers: [TicketController],
  // SubscriptionGuard is provided here so it can run at controller scope,
  // *after* JwtAuthGuard, where req.user is populated (see TicketController).
  providers: [TicketService, SubscriptionGuard],
  exports: [TicketService],
})
export class TicketModule {}
