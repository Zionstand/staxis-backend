import { JwtService } from '@nestjs/jwt';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

describe('AuthService credential validation', () => {
  const prisma = { user: { findUnique: jest.fn() } };
  const service = new AuthService(
    prisma as unknown as PrismaService,
    new JwtService(),
    {} as MailService,
    new EventEmitter2(),
  );

  beforeEach(() => jest.resetAllMocks());

  it('includes company membership in the authenticated request projection', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      companyId: 'company-1',
      admin: null,
    });
    await expect(service.findUserById('user-1')).resolves.toMatchObject({
      id: 'user-1',
      companyId: 'company-1',
    });
    const [query] = prisma.user.findUnique.mock.calls[0] as [
      { select: { companyId: boolean } },
    ];
    expect(query.select.companyId).toBe(true);
  });

  it('rejects an unknown account', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.validateUser('missing@example.test', 'password'),
    ).resolves.toBeNull();
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: 'missing@example.test', isDeleted: { not: true } },
    });
  });

  it('rejects an incorrect password', async () => {
    prisma.user.findUnique.mockResolvedValue({
      password: await bcrypt.hash('correct-password', 4),
    });
    await expect(
      service.validateUser('a@example.test', 'wrong-password'),
    ).resolves.toBeNull();
  });

  it('removes stored credentials from a validated account', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'a@example.test',
      password: await bcrypt.hash('correct-password', 4),
      refreshToken: 'stored-refresh-secret',
    });
    await expect(
      service.validateUser('a@example.test', 'correct-password'),
    ).resolves.toEqual({ id: 'user-1', email: 'a@example.test' });
  });

  it('directs passwordless accounts to Google sign-in', async () => {
    prisma.user.findUnique.mockResolvedValue({ password: null });
    await expect(
      service.validateUser('a@example.test', 'password'),
    ).rejects.toThrow('This account uses google sign-in');
  });
});
