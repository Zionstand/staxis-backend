import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { UploadService } from './upload.service';
import { PrismaService } from 'src/prisma/prisma.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

describe('UploadService storage boundary', () => {
  const file = {
    originalname: 'image.png',
    mimetype: 'image/png',
    buffer: Buffer.from('image'),
  };
  let send: jest.SpyInstance;
  let service: UploadService;

  beforeEach(() => {
    send = jest
      .spyOn(S3Client.prototype, 'send')
      .mockResolvedValue({} as never);
    service = new UploadService({} as PrismaService);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['uploadEditorImage', 'editor-images'],
    ['uploadPostCover', 'post-covers'],
  ] as const)('stores %s under its own prefix', async (method, prefix) => {
    const result = await service[method](file);
    expect(send).toHaveBeenCalledTimes(1);
    const command = (send.mock.calls as unknown[][])[0][0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Key: expect.stringMatching(
        new RegExp(`^${prefix}/.+-image\\.png$`),
      ) as unknown,
      Body: file.buffer,
      ContentType: file.mimetype,
      CacheControl: 'public, max-age=31536000, immutable',
    });
    expect(result.url).toBe(
      `${process.env.CLOUDFLARE_PUBLIC_URL}/${command.input.Key}`,
    );
  });

  it('propagates storage failure without returning an image URL', async () => {
    send.mockRejectedValue(new Error('Storage unavailable'));
    await expect(service.uploadEditorImage(file)).rejects.toThrow(
      'Storage unavailable',
    );
  });
});
