import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { AdminGuard } from 'src/guards/admin.guard';
import { SKIP_SUBSCRIPTION_KEY } from 'src/decorators/skip-subscription.decorator';
import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import { UploadController } from './upload.controller';
import { UploadService } from './upload.service';

describe('UploadController', () => {
  const uploads = {
    uploadProfilePicture: jest.fn(),
    uploadEditorImage: jest.fn(),
    uploadPostCover: jest.fn(),
  };
  const controller = new UploadController(uploads as unknown as UploadService);
  const pngFile = {
    originalname: 'avatar.png',
    mimetype: 'image/png',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
  };

  const makeReq = (
    id: string,
    role: 'CLIENT' | 'ADMIN' = 'CLIENT',
  ): AuthenticatedRequest =>
    ({ user: { id, role } }) as unknown as AuthenticatedRequest;

  beforeEach(() => jest.resetAllMocks());

  it('protects UploadController with JwtAuthGuard and admin upload routes with AdminGuard', () => {
    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      UploadController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);

    const editorGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      Reflect.get(UploadController.prototype, 'uploadEditorImage'),
    ) as unknown[];
    const coverGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      Reflect.get(UploadController.prototype, 'uploadPostCover'),
    ) as unknown[];
    expect(editorGuards).toContain(AdminGuard);
    expect(coverGuards).toContain(AdminGuard);

    const skipSub = Reflect.getMetadata(
      SKIP_SUBSCRIPTION_KEY,
      Reflect.get(UploadController.prototype, 'uploadProfilePicture'),
    ) as boolean | undefined;
    expect(skipSub).toBe(true);
  });

  it('rejects missing files on every upload route', async () => {
    await expect(
      controller.uploadProfilePicture(undefined, 'user-1', makeReq('user-1')),
    ).rejects.toThrow(BadRequestException);
    await expect(controller.uploadEditorImage(undefined)).rejects.toThrow(
      BadRequestException,
    );
    await expect(controller.uploadPostCover(undefined)).rejects.toThrow(
      BadRequestException,
    );
    expect(uploads.uploadProfilePicture).not.toHaveBeenCalled();
    expect(uploads.uploadEditorImage).not.toHaveBeenCalled();
    expect(uploads.uploadPostCover).not.toHaveBeenCalled();
  });

  it('rejects cross-user profile picture uploads with 403 Forbidden', async () => {
    await expect(
      controller.uploadProfilePicture(pngFile, 'user-2', makeReq('user-1')),
    ).rejects.toThrow(ForbiddenException);
    expect(uploads.uploadProfilePicture).not.toHaveBeenCalled();
  });

  it('allows the profile owner to upload their own profile picture', async () => {
    uploads.uploadProfilePicture.mockResolvedValue({ imageUrl: 'profile-url' });
    await expect(
      controller.uploadProfilePicture(pngFile, 'user-1', makeReq('user-1')),
    ).resolves.toEqual({ imageUrl: 'profile-url' });
    expect(uploads.uploadProfilePicture).toHaveBeenCalledWith(
      'user-1',
      pngFile,
    );
  });

  it('allows an ADMIN to upload a profile picture for another user', async () => {
    uploads.uploadProfilePicture.mockResolvedValue({ imageUrl: 'profile-url' });
    await expect(
      controller.uploadProfilePicture(
        pngFile,
        'user-2',
        makeReq('admin-1', 'ADMIN'),
      ),
    ).resolves.toEqual({ imageUrl: 'profile-url' });
    expect(uploads.uploadProfilePicture).toHaveBeenCalledWith(
      'user-2',
      pngFile,
    );
  });

  it.each(['uploadEditorImage', 'uploadPostCover'] as const)(
    'forwards %s and returns its URL',
    async (method) => {
      uploads[method].mockResolvedValue({ url: 'image-url' });
      await expect(controller[method](pngFile)).resolves.toEqual({
        url: 'image-url',
      });
      expect(uploads[method]).toHaveBeenCalledWith(pngFile);
    },
  );
});
