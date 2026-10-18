import { UploadController } from './upload.controller';
import { UploadService } from './upload.service';

describe('UploadController', () => {
  const uploads = {
    uploadProfilePicture: jest.fn(),
    uploadEditorImage: jest.fn(),
    uploadPostCover: jest.fn(),
  };
  const controller = new UploadController(uploads as unknown as UploadService);
  const file = {
    originalname: 'image.png',
    mimetype: 'image/png',
    buffer: Buffer.from('image'),
  };

  beforeEach(() => jest.resetAllMocks());

  it('rejects missing files on every upload route', async () => {
    await expect(
      controller.uploadProfilePicture(undefined, 'user-1'),
    ).rejects.toThrow('No file uploaded');
    await expect(controller.uploadEditorImage(undefined)).rejects.toThrow(
      'No file uploaded',
    );
    await expect(controller.uploadPostCover(undefined)).rejects.toThrow(
      'No file uploaded',
    );
    expect(uploads.uploadProfilePicture).not.toHaveBeenCalled();
    expect(uploads.uploadEditorImage).not.toHaveBeenCalled();
    expect(uploads.uploadPostCover).not.toHaveBeenCalled();
  });

  it('forwards the profile owner and file', async () => {
    uploads.uploadProfilePicture.mockResolvedValue({ imageUrl: 'profile-url' });
    await expect(
      controller.uploadProfilePicture(file, 'user-1'),
    ).resolves.toEqual({ imageUrl: 'profile-url' });
    expect(uploads.uploadProfilePicture).toHaveBeenCalledWith('user-1', file);
  });

  it.each(['uploadEditorImage', 'uploadPostCover'] as const)(
    'forwards %s and returns its URL',
    async (method) => {
      uploads[method].mockResolvedValue({ url: 'image-url' });
      await expect(controller[method](file)).resolves.toEqual({
        url: 'image-url',
      });
      expect(uploads[method]).toHaveBeenCalledWith(file);
    },
  );
});
