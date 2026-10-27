import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  PORTAL_SSO_AUDIENCE,
  PORTAL_SSO_ISSUER,
  PortalHandoffService,
} from './portal-handoff.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

const SECRET = 'portal-sso-secret-at-least-32-characters-x';

type User = {
  id: string;
  email: string;
  emailVerified: boolean;
  role: 'CLIENT' | 'ADMIN';
  companyId: string | null;
} | null;

function build(user: User) {
  const findUnique = jest.fn().mockResolvedValue(user);
  const service = new PortalHandoffService(
    { user: { findUnique } } as never,
    new JwtService({}),
  );
  return { service, findUnique };
}

const client: User = {
  id: 'u1',
  email: 'Ada@Acme.ng ',
  emailVerified: true,
  role: 'CLIENT',
  companyId: 'co-1',
};

const claimsOf = (url: string) => {
  const token = new URL(url).hash.replace('#token=', '');
  return new JwtService({}).verify<Record<string, any>>(token, {
    secret: SECRET,
    algorithms: ['HS256'],
    issuer: PORTAL_SSO_ISSUER,
    audience: PORTAL_SSO_AUDIENCE,
  });
};

describe('portal single sign-in handoff', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });
  const on = () => {
    process.env.PORTAL_SSO_SECRET = SECRET;
    process.env.PORTAL_URL = 'https://portal.zionstand.com';
  };

  it('is off, and reads nothing, until both settings exist', async () => {
    delete process.env.PORTAL_SSO_SECRET;
    delete process.env.PORTAL_URL;
    const { service, findUnique } = build(client);
    await expect(service.createHandoff('u1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    process.env.PORTAL_SSO_SECRET = 'too-short';
    process.env.PORTAL_URL = 'https://portal.zionstand.com';
    await expect(service.createHandoff('u1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('reports on or off without saying why', () => {
    delete process.env.PORTAL_SSO_SECRET;
    delete process.env.PORTAL_URL;
    expect(build(client).service.isEnabled()).toBe(false);
    on();
    expect(build(client).service.isEnabled()).toBe(true);
  });

  it('puts a one minute token for a client in the address fragment', async () => {
    on();
    const { service } = build(client);
    const { url } = await service.createHandoff('u1');
    expect(url.startsWith('https://portal.zionstand.com/sso#token=')).toBe(
      true,
    );
    expect(new URL(url).search).toBe('');
    const c = claimsOf(url);
    expect(c).toMatchObject({
      sub: 'u1',
      kind: 'client',
      email: 'ada@acme.ng',
      companyId: 'co-1',
      mfa: false,
    });
    expect(c.exp - c.iat).toBe(60);
    expect(typeof c.jti).toBe('string');
  });

  it('marks an administrator as staff and sends no company', async () => {
    on();
    const { service } = build({ ...client, role: 'ADMIN', companyId: null });
    const c = claimsOf((await service.createHandoff('u1')).url);
    expect(c.kind).toBe('staff');
    expect(c.companyId).toBeUndefined();
  });

  it('gives every handoff its own id', async () => {
    on();
    const { service } = build(client);
    const a = claimsOf((await service.createHandoff('u1')).url);
    const b = claimsOf((await service.createHandoff('u1')).url);
    expect(a.jti).not.toBe(b.jti);
  });

  it('refuses an unverified email, a client with no company, and a missing account', async () => {
    on();
    await expect(
      build({ ...client, emailVerified: false }).service.createHandoff('u1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build({ ...client, companyId: null }).service.createHandoff('u1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build(null).service.createHandoff('u1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('never accepts a plain http portal address in production', async () => {
    on();
    process.env.PORTAL_URL = 'http://portal.zionstand.com';
    process.env.NODE_ENV = 'production';
    await expect(
      build(client).service.createHandoff('u1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('allows localhost over http outside production', async () => {
    on();
    process.env.PORTAL_URL = 'http://localhost:5173';
    process.env.NODE_ENV = 'development';
    const { url } = await build(client).service.createHandoff('u1');
    expect(url.startsWith('http://localhost:5173/sso#token=')).toBe(true);
  });
});
