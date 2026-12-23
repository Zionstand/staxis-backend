export interface UploadedImage {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}
import {
  BadRequestException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { PrismaService } from 'src/prisma/prisma.service';
import { randomUUID } from 'crypto';
import { notDeleted } from 'src/utils/prismaFilters';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

interface ValidatedImageType {
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  ext: '.jpg' | '.png' | '.webp';
}

const SAFE_USER_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  image: true,
  role: true,
  companyId: true,
} as const;

function detectImageType(buffer: Buffer | undefined): ValidatedImageType {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new BadRequestException(
      'Invalid or unsupported image file. Only JPEG, PNG, and WebP are allowed.',
    );
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new BadRequestException('Image exceeds the 5 MB maximum size.');
  }

  // JPEG: FF D8 FF
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { contentType: 'image/jpeg', ext: '.jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { contentType: 'image/png', ext: '.png' };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { contentType: 'image/webp', ext: '.webp' };
  }

  throw new BadRequestException(
    'Invalid or unsupported image file. Only JPEG, PNG, and WebP are allowed.',
  );
}

@Injectable()
export class UploadService {
  private s3: S3Client;
  private bucket = process.env.CLOUDFLARE_BUCKET_NAME;
  private publicUrl = process.env.CLOUDFLARE_PUBLIC_URL;

  constructor(private prisma: PrismaService) {
    this.s3 = new S3Client({
      region: 'auto', // Cloudflare uses 'auto'
      endpoint: `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: process.env.CLOUDFLARE_ACCESS_KEY_ID!,
        secretAccessKey: process.env.CLOUDFLARE_SECRET_ACCESS_KEY!,
      },
    });
  }

  async uploadProfilePicture(userId: string, file: UploadedImage) {
    const detected = detectImageType(file.buffer);
    try {
      // 🔹 Fetch user to check for existing image
      const user = await this.prisma.user.findUnique({
        where: { id: userId, ...notDeleted() },
        select: { id: true, image: true },
      });
      if (!user) throw new NotFoundException('User not found');

      // 🔹 If user already has an R2-hosted image, delete it from Cloudflare R2
      if (
        this.publicUrl &&
        user.image &&
        user.image.startsWith(`${this.publicUrl}/`)
      ) {
        try {
          // Extract the object key from the stored image URL
          const oldKey = user.image.slice(`${this.publicUrl}/`.length);
          await this.s3.send(
            new DeleteObjectCommand({
              Bucket: this.bucket,
              Key: oldKey,
            }),
          );
        } catch (deleteErr) {
          console.warn(
            'Failed to delete old image from Cloudflare R2:',
            deleteErr,
          );
          // We won’t block the upload just because delete failed
        }
      }

      // 🔹 Generate a safe UUID-based key and upload validated image
      const key = `profile-pictures/${userId}/${randomUUID()}${detected.ext}`;

      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: file.buffer,
          ContentType: detected.contentType,
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      );

      const fileUrl = `${this.publicUrl}/${key}`;

      // 🔹 Update user record and return strictly sanitized fields
      const updatedUser = await this.prisma.user.update({
        where: { id: userId },
        data: { image: fileUrl },
        select: SAFE_USER_SELECT,
      });

      return {
        message: 'Profile picture uploaded successfully!',
        imageUrl: fileUrl,
        user: updatedUser,
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new InternalServerErrorException('Cloudflare R2 upload failed');
    }
  }

  /** Upload an image for the rich-text editor (no user association). */
  async uploadEditorImage(file: UploadedImage): Promise<{ url: string }> {
    const detected = detectImageType(file.buffer);
    const key = `editor-images/${randomUUID()}${detected.ext}`;
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: detected.contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    return { url: `${this.publicUrl}/${key}` };
  }

  /** Upload a blog post cover image. Returns { url }. */
  async uploadPostCover(file: UploadedImage): Promise<{ url: string }> {
    const detected = detectImageType(file.buffer);
    const key = `post-covers/${randomUUID()}${detected.ext}`;
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: detected.contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    return { url: `${this.publicUrl}/${key}` };
  }
}
