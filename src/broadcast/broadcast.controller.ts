import {
  Body,
  Controller,
  Delete,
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

  /** All tracks from the DB — used to build the audience selector. */
  @Get('tracks')
  getTracks() {
    return this.broadcastService.getTracks();
  }

  /**
   * Recipient list. Pass ?trackIds=id1&trackIds=id2 to filter by tracks.
   * Omit trackIds to get all users.
   */
  @Get('recipients')
  getRecipients(
    @Query('search') search?: string,
    @Query('trackIds') trackIds?: string | string[],
  ) {
    const ids = trackIds
      ? Array.isArray(trackIds)
        ? trackIds
        : [trackIds]
      : undefined;
    return this.broadcastService.getRecipients(search, ids);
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

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  deleteBroadcast(@Param('id') id: string) {
    return this.broadcastService.deleteBroadcast(id);
  }
}
