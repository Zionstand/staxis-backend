import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { BroadcastService } from './broadcast.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { CreateBroadcastDto } from './dto/create-broadcast.dto';

@UseGuards(JwtAuthGuard)
@Controller('broadcast')
export class BroadcastController {
  constructor(private broadcastService: BroadcastService) {}

  @Get('recipients')
  getRecipients(@Query('search') search?: string) {
    return this.broadcastService.getRecipients(search);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  sendBroadcast(@Body() dto: CreateBroadcastDto, @Req() req: any) {
    return this.broadcastService.sendBroadcast(dto, req.user?.id);
  }

  @Get()
  getBroadcasts() {
    return this.broadcastService.getBroadcasts();
  }

  @Get(':id')
  getBroadcastDetail(@Param('id') id: string) {
    return this.broadcastService.getBroadcastDetail(id);
  }
}
