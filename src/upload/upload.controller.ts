import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import type { UploadedImage } from './upload.service';
// src/upload/upload.controller.ts
import {
  Controller,
  Post,
  Param,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { AdminGuard } from 'src/guards/admin.guard';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { UploadService } from './upload.service';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const IMAGE_UPLOAD_OPTIONS = { limits: { fileSize: MAX_UPLOAD_BYTES } };

@Controller('upload')
@UseGuards(JwtAuthGuard)
@Throttle({ default: { ttl: 60_000, limit: 20 } })
export class UploadController {
  constructor(private readonly uploadService: UploadService) {}

  @Post('profile/:userId')
  @SkipSubscriptionCheck()
  @UseInterceptors(FileInterceptor('file', IMAGE_UPLOAD_OPTIONS))
  async uploadProfilePicture(
    @UploadedFile() file: UploadedImage | undefined,
    @Param('userId') userId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!file) throw new BadRequestException('No file uploaded');
    if (req.user?.id !== userId && req.user?.role !== 'ADMIN') {
      throw new ForbiddenException(
        'You can only update your own profile picture',
      );
    }
    return this.uploadService.uploadProfilePicture(userId, file);
  }

  /** Upload an image for use inside the rich-text editor. Returns { url }. */
  @Post('editor-image')
  @UseGuards(AdminGuard)
  @UseInterceptors(FileInterceptor('file', IMAGE_UPLOAD_OPTIONS))
  async uploadEditorImage(@UploadedFile() file: UploadedImage | undefined) {
    if (!file) throw new BadRequestException('No file uploaded');
    return this.uploadService.uploadEditorImage(file);
  }

  /** Upload a blog post cover image. Returns { url }. */
  @Post('post-cover')
  @UseGuards(AdminGuard)
  @UseInterceptors(FileInterceptor('file', IMAGE_UPLOAD_OPTIONS))
  async uploadPostCover(@UploadedFile() file: UploadedImage | undefined) {
    if (!file) throw new BadRequestException('No file uploaded');
    return this.uploadService.uploadPostCover(file);
  }
}
