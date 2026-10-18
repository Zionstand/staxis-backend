// Test-only database boundary evaluates dynamic Prisma predicates against mutable
// snapshots. The deliberately partial Prisma/mail doubles preserve async races;
// these suppressions are confined to that test boundary, never production code.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
import { JwtService } from '@nestjs/jwt';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { UserService } from '../user/user.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

// An isolated database boundary: conditional writes match against current state,
// while reads return snapshots, allowing deterministic stale-read races.
function databaseFor(row: Record<string, any>) {
  const matches = (where: Record<string, any>) =>
    Object.entries(where).every(([key, value]) => {
      if (key === 'OR') return value.some(matches);
      if (value === undefined) return true;
      if (value instanceof Date) return +row[key] === +value;
      if (value && typeof value === 'object') {
        return Object.entries(value).every(([op, operand]: [string, any]) => {
          if (op === 'lt') return row[key] < operand;
          if (op === 'gt') return row[key] > operand;
          if (op === 'lte') return row[key] <= operand;
          if (op === 'not') return row[key] !== operand;
          throw new Error(`Unsupported predicate ${op}`);
        });
      }
      return row[key] === value;
    });
  const apply = (data: Record<string, any>) => {
    for (const [key, value] of Object.entries(data)) {
      row[key] =
        value && typeof value === 'object' && 'increment' in value
          ? row[key] + value.increment
          : value && typeof value === 'object' && 'decrement' in value
            ? row[key] - value.decrement
            : value;
    }
  };
  const db = {
    beforeWrite: undefined as undefined | (() => void),
    user: {
      findUnique: jest.fn(async ({ where, select }: any) => {
        if (!matches(where)) return null;
        return select
          ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]))
          : { ...row };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        db.beforeWrite?.();
        if (!matches(where)) throw new Error('Record not found');
        apply(data);
        return { ...row };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        db.beforeWrite?.();
        if (!matches(where)) return { count: 0 };
        apply(data);
        return { count: 1 };
      }),
    },
    admin: { findFirst: jest.fn(async () => null) },
  };
  return db;
}

describe('password recovery and session revocation', () => {
  let row: Record<string, any> &
    Pick<
      Parameters<AuthService['login']>[0],
      'id' | 'email' | 'role' | 'sessionVersion'
    >;
  let db: ReturnType<typeof databaseFor>;
  let auth: AuthService;
  let mail: { sendMail: jest.Mock };
  let jwt: JwtService;
  const reset = {
    email: 'person@example.test',
    otp: '123456',
    newPassword: 'replacement-password',
    confirmPassword: 'replacement-password',
  };

  beforeEach(async () => {
    process.env.JWT_SECRET = 'test-access-secret';
    process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
    row = {
      id: 'user-1',
      email: reset.email,
      firstName: 'Person',
      lastName: 'Test',
      password: await bcrypt.hash('old-password', 4),
      role: 'CLIENT',
      isDeleted: false,
      refreshToken: null,
      sessionVersion: 0,
      resetOTP: await bcrypt.hash('123456', 4),
      resetOTPExpiry: new Date(Date.now() + 600000),
      resetOTPAttempts: 0,
      resetOTPRequestCount: 0,
      resetOTPWindowStart: new Date(),
      resetOTPSentAt: null,
      admin: null,
    };
    db = databaseFor(row);
    mail = { sendMail: jest.fn(async () => true) };
    jwt = new JwtService();
    auth = new AuthService(db as any, jwt, mail as any, new EventEmitter2());
  });
  afterEach(() => jest.restoreAllMocks());

  it('rejects both refresh and access credentials minted before password recovery', async () => {
    const tokens = await auth.login({ ...row });
    await auth.setNewPassword(reset);
    expect(row.refreshToken).toBeNull();
    expect(await auth.refreshTokens(tokens.refresh_token)).toBeNull();
    const strategy = new JwtStrategy(auth);
    await expect(
      strategy.validate(
        jwt.verify(tokens.access_token, { secret: process.env.JWT_SECRET }),
      ),
    ).rejects.toThrow();
    expect(await bcrypt.compare(reset.newPassword, row.password)).toBe(true);
  });

  it('password change invalidates outstanding recovery codes and all sessions', async () => {
    row.refreshToken = 'stolen-refresh';
    await new UserService(db as any).changePassword(
      row.id,
      'old-password',
      reset.newPassword,
      reset.newPassword,
    );
    expect(row.refreshToken).toBeNull();
    expect(row.resetOTP).toBeNull();
    expect(row.resetOTPExpiry).toBeNull();
    expect(row.sessionVersion).toBe(1);
    await expect(auth.setNewPassword(reset)).rejects.toThrow();
  });

  it('shares a five-comparison budget between verify and direct reset calls across instances', async () => {
    const second = new AuthService(
      db as any,
      jwt,
      mail as any,
      new EventEmitter2(),
    );
    for (let i = 0; i < 3; i++)
      await expect(auth.verifyCode('000000', row.email)).rejects.toThrow();
    for (let i = 0; i < 2; i++)
      await expect(
        second.setNewPassword({ ...reset, otp: '000000' }),
      ).rejects.toThrow();
    await expect(auth.setNewPassword(reset)).rejects.toThrow();
    expect(await bcrypt.compare('old-password', row.password)).toBe(true);
  });

  it('allows at most five concurrent valid verifications of one challenge', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => auth.verifyCode('123456', row.email)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
  });

  it('allows only one final reset to consume a code concurrently', async () => {
    const results = await Promise.allSettled([
      auth.setNewPassword(reset),
      auth.setNewPassword(reset),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('uses the cryptographic generator and returns the same reset response for absent accounts', async () => {
    jest.spyOn(crypto, 'randomInt').mockReturnValue(654321 as never);
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const existing = await auth.sendPasswordResetOTP(row.email);
    expect(await bcrypt.compare('654321', row.resetOTP)).toBe(true);
    await expect(
      auth.sendPasswordResetOTP('missing@example.test'),
    ).resolves.toEqual(existing);
  });

  it('limits concurrent resends and preserves the shared attempt budget', async () => {
    row.resetOTPAttempts = 4;
    await Promise.all(
      Array.from({ length: 8 }, () => auth.sendPasswordResetOTP(row.email)),
    );
    expect(mail.sendMail).toHaveBeenCalledTimes(1);
    expect(row.resetOTPAttempts).toBe(4);
    row.resetOTPSentAt = new Date(Date.now() - 61000);
    await auth.sendPasswordResetOTP(row.email);
    row.resetOTPSentAt = new Date(Date.now() - 61000);
    await auth.sendPasswordResetOTP(row.email);
    row.resetOTPSentAt = new Date(Date.now() - 61000);
    await auth.sendPasswordResetOTP(row.email);
    expect(mail.sendMail).toHaveBeenCalledTimes(3);
  });

  it('does not restore a session if logout wins a refresh write race', async () => {
    const tokens = await auth.login({ ...row });
    db.beforeWrite = () => {
      row.refreshToken = null;
    };
    expect(await auth.refreshTokens(tokens.refresh_token)).toBeNull();
    expect(row.refreshToken).toBeNull();
  });

  it('rotates refresh tokens even within the same second', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1791869000000);
    const tokens = await auth.login({ ...row });
    const rotated = await auth.refreshTokens(tokens.refresh_token);
    expect(rotated?.newRefreshToken).not.toBe(tokens.refresh_token);
    const again = await auth.refreshTokens(rotated!.newRefreshToken);
    expect(again?.newRefreshToken).not.toBe(rotated!.newRefreshToken);
    expect(await auth.refreshTokens(tokens.refresh_token)).toBeNull();
  });

  it('rejects login based on credentials validated before a reset or logout', async () => {
    const validated = { ...row };
    row.sessionVersion++;
    await expect(auth.login(validated)).rejects.toThrow();
    expect(row.refreshToken).toBeNull();
  });

  it('rejects expired codes and makes successful reset codes single-use', async () => {
    row.resetOTPExpiry = new Date(Date.now() - 1);
    await expect(auth.verifyCode(reset.otp, reset.email)).rejects.toThrow();
    await expect(auth.setNewPassword(reset)).rejects.toThrow();
    row.resetOTPExpiry = new Date(Date.now() + 600000);
    await auth.setNewPassword(reset);
    await expect(auth.setNewPassword(reset)).rejects.toThrow();
  });

  it('renews exhausted recovery budgets after one hour', async () => {
    row.resetOTPAttempts = 5;
    row.resetOTPRequestCount = 3;
    row.resetOTPWindowStart = new Date(Date.now() - 3600001);
    row.resetOTPSentAt = new Date(Date.now() - 3600001);
    await auth.sendPasswordResetOTP(row.email);
    expect(row.resetOTPAttempts).toBe(0);
    expect(row.resetOTPRequestCount).toBe(1);
    expect(mail.sendMail).toHaveBeenCalledTimes(1);
  });

  it('stores only a digest of new refresh credentials', async () => {
    const tokens = await auth.login({ ...row });
    expect(row.refreshToken).not.toBe(tokens.refresh_token);
    expect(row.refreshToken).toMatch(/^sha256:[a-f0-9]{64}$/);
    const rotated = await auth.refreshTokens(tokens.refresh_token);
    expect(rotated).not.toBeNull();
    expect(row.refreshToken).not.toBe(rotated!.newRefreshToken);
    expect(row.refreshToken).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it('accepts a legacy plaintext refresh credential once and upgrades its storage', async () => {
    const legacy = jwt.sign(
      { sub: row.id, email: row.email },
      { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '1h' },
    );
    row.refreshToken = legacy;
    const rotated = await auth.refreshTokens(legacy);
    expect(rotated).not.toBeNull();
    expect(row.refreshToken).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(await auth.refreshTokens(legacy)).toBeNull();
  });

  it('returns the generic response when recovery email delivery fails', async () => {
    const absent = await auth.sendPasswordResetOTP('absent@example.test');
    // MailService catches provider errors and returns false.
    mail.sendMail.mockResolvedValueOnce(false);
    await expect(auth.sendPasswordResetOTP(row.email)).resolves.toEqual(absent);
  });

  it('logout revokes access and cannot be undone by a stale login', async () => {
    const validated = { ...row };
    const tokens = await auth.login(validated);
    await auth.logout(tokens.refresh_token);
    expect(row.refreshToken).toBeNull();
    await expect(auth.login(validated)).rejects.toThrow();
    const strategy = new JwtStrategy(auth);
    await expect(
      strategy.validate(
        jwt.verify(tokens.access_token, { secret: process.env.JWT_SECRET }),
      ),
    ).rejects.toThrow();
  });

  it('does not let an old logout revoke a replacement login for the same account', async () => {
    const oldSession = await auth.login({ ...row });
    const replacement = await auth.login({ ...row });
    await auth.logout(oldSession.refresh_token);
    const strategy = new JwtStrategy(auth);
    await expect(
      strategy.validate(
        jwt.verify(replacement.access_token, {
          secret: process.env.JWT_SECRET,
        }),
      ),
    ).resolves.toMatchObject({ id: row.id });
    expect(await auth.refreshTokens(replacement.refresh_token)).not.toBeNull();
    await expect(
      strategy.validate(
        jwt.verify(oldSession.access_token, { secret: process.env.JWT_SECRET }),
      ),
    ).rejects.toThrow();
  });

  it('allows logout to revoke a token rotated within the same login session', async () => {
    const tokens = await auth.login({ ...row });
    const rotated = await auth.refreshTokens(tokens.refresh_token);
    await auth.logout(tokens.refresh_token);
    expect(await auth.refreshTokens(rotated!.newRefreshToken)).toBeNull();
  });

  it('rejects a pending login when password recovery commits before its session write', async () => {
    const write = db.user.updateMany.getMockImplementation()!;
    db.user.updateMany.mockImplementationOnce(async (args) => {
      await auth.setNewPassword(reset);
      return write(args);
    });
    await expect(auth.login({ ...row })).rejects.toThrow();
    expect(row.refreshToken).toBeNull();
    expect(await bcrypt.compare(reset.newPassword, row.password)).toBe(true);
  });

  it('allows a correct verification after four failures to proceed to the final reset', async () => {
    for (let i = 0; i < 4; i++)
      await expect(auth.verifyCode('000000', row.email)).rejects.toThrow();
    await auth.verifyCode(reset.otp, row.email);
    await expect(auth.setNewPassword(reset)).resolves.toMatchObject({
      message: expect.any(String),
    });
    expect(await bcrypt.compare(reset.newPassword, row.password)).toBe(true);
  });
});
