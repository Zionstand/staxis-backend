import { ConflictException } from '@nestjs/common';
jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
import { PrismaService } from 'src/prisma/prisma.service';
import {
  DataRightsService,
  RESPONSE_DAYS,
  RETENTION_MONTHS,
} from './data-rights.service';

const DAY = 86_400_000;

function makePrisma() {
  return {
    user: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn((a: unknown) => a),
    },
    dataRequest: {
      create: jest.fn((a: unknown) => a),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn((a: unknown) => a),
    },
    pushToken: { deleteMany: jest.fn(() => ({ count: 2 })) },
    notification: {
      deleteMany: jest.fn(() => ({ count: 5 })),
      findMany: jest.fn(() => []),
    },
    serviceRequest: {
      updateMany: jest.fn(() => ({ count: 1 })),
      findMany: jest.fn(() => []),
    },
    serviceOrder: {
      updateMany: jest.fn(() => ({ count: 0 })),
      findMany: jest.fn(() => []),
    },
    auditSubmission: {
      deleteMany: jest.fn(() => ({ count: 1 })),
      findMany: jest.fn(() => []),
    },
    ticket: { findMany: jest.fn(() => []) },
    transaction: { findMany: jest.fn(() => []) },
    dripEmailLog: { findMany: jest.fn(() => []) },
    $transaction: jest.fn((ops: unknown[]) => Promise.resolve(ops)),
  };
}

describe('DataRightsService', () => {
  it('logs a request with a 30 day deadline and links the account', async () => {
    const prisma = makePrisma();
    prisma.user.findFirst.mockResolvedValue({ id: 'u1' });
    const svc = new DataRightsService(prisma as unknown as PrismaService);
    const before = Date.now();
    const out = (await svc.createRequest(
      { email: ' Ada@Acme.NG ', type: 'ACCESS' },
      'admin1',
    )) as unknown as {
      data: {
        requesterEmail: string;
        userId: string;
        dueAt: Date;
        receivedAt: Date;
      };
    };
    expect(out.data.requesterEmail).toBe('ada@acme.ng');
    expect(out.data.userId).toBe('u1');
    const days =
      (out.data.dueAt.getTime() - out.data.receivedAt.getTime()) / DAY;
    expect(days).toBe(RESPONSE_DAYS);
    expect(out.data.receivedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('erases personal details, keeps the account row, and clears sessions', async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      email: 'ada@acme.ng',
      erasedAt: null,
      admin: null,
    });
    const svc = new DataRightsService(prisma as unknown as PrismaService);
    const out = await svc.erase('u1');
    const data = (
      prisma.user.update.mock.calls as [{ data: Record<string, unknown> }][]
    )[0][0].data;
    expect(data.email).toBe('erased-u1@erased.invalid');
    expect(data).toMatchObject({
      firstName: 'Erased',
      password: null,
      refreshToken: null,
      phoneNumber: null,
      address: null,
      googleId: null,
      isDeleted: true,
    });
    expect(data.sessionVersion).toEqual({ increment: 1 });
    expect(data.erasedAt).toBeInstanceOf(Date);
    const orderUpdateData = (
      prisma.serviceOrder.updateMany.mock.calls as unknown as [
        { data: Record<string, unknown> },
      ][]
    )[0][0].data;
    expect(orderUpdateData).toMatchObject({
      guestEmail: null,
      guestName: 'Erased',
    });
    expect(out).toMatchObject({
      erased: true,
      removed: { pushTokens: 2, notifications: 5, auditSubmissions: 1 },
      anonymised: { serviceRequests: 1 },
    });
  });

  it('is safe to repeat and refuses to erase a team member', async () => {
    const prisma = makePrisma();
    const svc = new DataRightsService(prisma as unknown as PrismaService);
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'u1',
      email: 'x',
      erasedAt: new Date(),
      admin: null,
    });
    expect(await svc.erase('u1')).toEqual({ alreadyErased: true });
    expect(prisma.user.update).not.toHaveBeenCalled();
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'a1',
      email: 'x',
      erasedAt: null,
      admin: { id: 'adm' },
    });
    await expect(svc.erase('a1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('purges only closed accounts past 12 months, never team members', async () => {
    const prisma = makePrisma();
    prisma.user.findMany.mockResolvedValue([{ id: 'old1' }]);
    prisma.user.findUnique.mockResolvedValue({
      id: 'old1',
      email: 'o@x.ng',
      erasedAt: null,
      admin: null,
    });
    const svc = new DataRightsService(prisma as unknown as PrismaService);
    const now = new Date('2026-11-05T10:00:00Z');
    expect(await svc.purgeExpired(now)).toBe(1);
    const where = (
      prisma.user.findMany.mock.calls as [
        { where: { OR: [{ deletedAt: { lt: Date } }, { deletedAt: null }] } },
      ][]
    )[0][0].where;
    expect(where).toMatchObject({
      isDeleted: true,
      erasedAt: null,
      admin: { is: null },
    });
    const cutoff = where.OR[0].deletedAt.lt;
    expect(cutoff.toISOString()).toBe('2025-11-05T10:00:00.000Z');
    expect(RETENTION_MONTHS).toBe(12);
    // Accounts closed before deletedAt existed are judged by their last update.
    expect(where.OR[1]).toMatchObject({ deletedAt: null });
  });

  it('exports an account without secrets', async () => {
    const prisma = makePrisma();
    prisma.dataRequest.findUnique.mockResolvedValue({
      id: 'r1',
      type: 'ACCESS',
      requesterEmail: 'ada@acme.ng',
      userId: 'u1',
      receivedAt: new Date(),
      dueAt: new Date(),
    });
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      email: 'ada@acme.ng',
      company: { id: 'c1', name: 'Acme' },
    });
    const svc = new DataRightsService(prisma as unknown as PrismaService);
    const out = (await svc.exportFor('r1')) as unknown as {
      account: { email: string };
    } & Record<string, unknown>;
    const select = (
      prisma.user.findUnique.mock.calls as [
        { select: Record<string, unknown> },
      ][]
    )[0][0].select;
    for (const secret of [
      'password',
      'refreshToken',
      'resetOTP',
      'verificationCode',
      'googleId',
    ])
      expect(select[secret]).toBeUndefined();
    expect(out.account.email).toBe('ada@acme.ng');
    expect(Object.keys(out)).toEqual(
      expect.arrayContaining([
        'tickets',
        'notifications',
        'transactions',
        'serviceRequests',
        'auditSubmissions',
      ]),
    );
    const txSelect = (
      prisma.transaction.findMany.mock.calls as unknown as [
        { select: Record<string, unknown> },
      ][]
    )[0][0].select;
    expect(txSelect.checkoutSnapshot).toBeUndefined();
  });
});
