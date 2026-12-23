import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { UploadService } from './upload.service';
import { PrismaService } from 'src/prisma/prisma.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

const PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_BUFFER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BUFFER = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from([0x56, 0x50, 0x38, 0x20]),
]);

describe('UploadService storage boundary & security', () => {
  const originalPublicUrl = process.env.CLOUDFLARE_PUBLIC_URL;
  let send: jest.SpyInstance;
  let prisma: {
    user: { findUnique: jest.Mock; update: jest.Mock };
  };
  let service: UploadService;

  beforeEach(() => {
    process.env.CLOUDFLARE_PUBLIC_URL = 'https://cdn.staxis.test';
    send = jest
      .spyOn(S3Client.prototype, 'send')
      .mockResolvedValue({} as never);
    prisma = {
      user: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    };
    service = new UploadService(prisma as unknown as PrismaService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalPublicUrl === undefined) {
      delete process.env.CLOUDFLARE_PUBLIC_URL;
    } else {
      process.env.CLOUDFLARE_PUBLIC_URL = originalPublicUrl;
    }
  });

  it.each([
    ['PNG', PNG_BUFFER, 'image/png', '.png'],
    ['JPEG', JPEG_BUFFER, 'image/jpeg', '.jpg'],
    ['WebP', WEBP_BUFFER, 'image/webp', '.webp'],
  ] as const)(
    'validates %s magic bytes, ignores spoofed filename/mimetype, and stores under UUID key',
    async (_label, buffer, expectedType, expectedExt) => {
      const spoofed = {
        originalname: '../../evil.html',
        mimetype: 'text/html',
        buffer,
      };
      const result = await service.uploadEditorImage(spoofed);
      expect(send).toHaveBeenCalledTimes(1);
      const command = (
        send.mock.calls as unknown[][]
      )[0][0] as PutObjectCommand;
      expect(command).toBeInstanceOf(PutObjectCommand);
      expect(command.input.Key).toMatch(
        new RegExp(`^editor-images/[0-9a-f-]{36}\\${expectedExt}$`),
      );
      expect(command.input.Key).not.toContain('evil');
      expect(command.input.ContentType).toBe(expectedType);
      expect(command.input.CacheControl).toBe(
        'public, max-age=31536000, immutable',
      );
      expect(result.url).toBe(
        `https://cdn.staxis.test/${String(command.input.Key)}`,
      );
    },
  );

  it.each([
    ['HTML payload', Buffer.from('<html><script>alert(1)</script></html>')],
    ['SVG payload', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['empty buffer', Buffer.alloc(0)],
    ['plain text', Buffer.from('not an image at all')],
  ])(
    'rejects %s even with spoofed image/png mimetype without calling R2',
    async (_label, buffer) => {
      const badFile = {
        originalname: 'innocent.png',
        mimetype: 'image/png',
        buffer,
      };
      await expect(service.uploadEditorImage(badFile)).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.uploadPostCover(badFile)).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        service.uploadProfilePicture('user-1', badFile),
      ).rejects.toThrow(BadRequestException);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('stores post covers under post-covers/ with validated extension', async () => {
    const result = await service.uploadPostCover({
      originalname: 'cover.jpeg',
      mimetype: 'application/octet-stream',
      buffer: JPEG_BUFFER,
    });
    const command = (send.mock.calls as unknown[][])[0][0] as PutObjectCommand;
    expect(command.input.Key).toMatch(/^post-covers\/[0-9a-f-]{36}\.jpg$/);
    expect(command.input.ContentType).toBe('image/jpeg');
    expect(result.url).toBe(
      `https://cdn.staxis.test/${String(command.input.Key)}`,
    );
  });

  it('returns only safe user fields and never selects/leaks secrets on profile upload', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      image: 'https://cdn.staxis.test/profile-pictures/user-1/old.png',
    });
    prisma.user.update.mockResolvedValue({
      id: 'user-1',
      email: 'alice@example.test',
      firstName: 'Alice',
      lastName: 'Ade',
      image: 'https://cdn.staxis.test/profile-pictures/user-1/new.png',
      role: 'CLIENT',
      companyId: 'company-1',
    });

    const res = await service.uploadProfilePicture('user-1', {
      originalname: 'me.png',
      mimetype: 'image/png',
      buffer: PNG_BUFFER,
    });

    // Old R2 object deleted, new object uploaded
    expect(send).toHaveBeenCalledTimes(2);
    expect((send.mock.calls as unknown[][])[0][0]).toBeInstanceOf(
      DeleteObjectCommand,
    );
    expect(
      ((send.mock.calls as unknown[][])[0][0] as DeleteObjectCommand).input.Key,
    ).toBe('profile-pictures/user-1/old.png');
    expect((send.mock.calls as unknown[][])[1][0]).toBeInstanceOf(
      PutObjectCommand,
    );

    const updateArgs = (
      prisma.user.update.mock.calls as [{ select: Record<string, boolean> }][]
    )[0][0];
    expect(updateArgs.select).toEqual({
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      image: true,
      role: true,
      companyId: true,
    });
    expect(updateArgs.select.password).toBeUndefined();
    expect(updateArgs.select.refreshToken).toBeUndefined();
    expect(updateArgs.select.resetOTP).toBeUndefined();
    expect(updateArgs.select.verificationCode).toBeUndefined();
    expect(res.user).not.toHaveProperty('password');
    expect(res.user).not.toHaveProperty('refreshToken');
  });

  it('does not attempt R2 deletion for external Google avatar URLs', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      image: 'https://lh3.googleusercontent.com/a/avatar-123',
    });
    prisma.user.update.mockResolvedValue({
      id: 'user-1',
      email: 'alice@example.test',
      firstName: 'Alice',
      lastName: 'Ade',
      image: 'https://cdn.staxis.test/profile-pictures/user-1/new.jpg',
      role: 'CLIENT',
      companyId: null,
    });

    await service.uploadProfilePicture('user-1', {
      originalname: 'me.jpg',
      mimetype: 'image/jpeg',
      buffer: JPEG_BUFFER,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls as unknown[][])[0][0]).toBeInstanceOf(
      PutObjectCommand,
    );
  });

  it('preserves NotFoundException instead of turning it into 500', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.uploadProfilePicture('missing-user', {
        originalname: 'me.png',
        mimetype: 'image/png',
        buffer: PNG_BUFFER,
      }),
    ).rejects.toThrow(NotFoundException);
    expect(send).not.toHaveBeenCalled();
  });

  it('throws InternalServerErrorException on unexpected R2 failure during profile upload', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', image: null });
    send.mockRejectedValue(new Error('R2 down'));
    await expect(
      service.uploadProfilePicture('user-1', {
        originalname: 'me.png',
        mimetype: 'image/png',
        buffer: PNG_BUFFER,
      }),
    ).rejects.toThrow(InternalServerErrorException);
  });

  it('propagates storage failure on editor upload without returning an image URL', async () => {
    send.mockRejectedValue(new Error('Storage unavailable'));
    await expect(
      service.uploadEditorImage({
        originalname: 'img.png',
        mimetype: 'image/png',
        buffer: PNG_BUFFER,
      }),
    ).rejects.toThrow('Storage unavailable');
  });
});
