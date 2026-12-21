import { MailService } from 'src/mail/mail.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { BankTransferLifecycleService } from './bank-transfer-lifecycle.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));

describe('unpaid transfer invoices', () => {
  const day = 24 * 60 * 60 * 1000;
  const dueAt = new Date('2026-03-08T09:00:00Z');
  const at = (days: number) => new Date(dueAt.getTime() + days * day);
  const database = {
    transaction: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    user: { findUnique: jest.fn() },
  };
  const mail = { sendMail: jest.fn() };
  const service = new BankTransferLifecycleService(
    database as unknown as PrismaService,
    mail as unknown as MailService,
  );
  const row = (extra: Record<string, unknown> = {}) => ({
    id: 'tx1',
    companyId: 'c1',
    status: 'AwaitingTransfer',
    paystackRef: 'staxis-transfer-1',
    checkoutSnapshot: {
      version: 1,
      ownerUserId: 'u1',
      createdAt: at(-7).toISOString(),
      authorizationUrl: '',
      reference: 'staxis-transfer-1',
      amount: 90000,
      discountAmount: 0,
      subtotal: 90000,
      bundleDiscount: 0,
      cycleDiscount: 0,
      lineItems: [
        {
          planId: 'p1',
          name: 'Growth',
          trackTitle: 'IT',
          monthlyAmount: 90000,
          periodAmount: 90000,
        },
      ],
      billingCycle: 'monthly',
      selectedPlans: ['p1'],
      mode: 'replace',
      autoRenew: false,
      bankTransfer: {
        code: 'STX-ABCDEF12',
        dueAt: dueAt.toISOString(),
        checkout: {},
        signature: 'sig',
        ...extra,
      },
    },
  });
  const firstMail = () =>
    (mail.sendMail.mock.calls[0] as [{ subject: string; html: string }])[0];

  beforeEach(() => {
    jest.resetAllMocks();
    process.env.FRONTEND_URL = 'https://app.test';
    process.env.BANK_TRANSFER_BANK_NAME = 'Test Bank';
    process.env.BANK_TRANSFER_ACCOUNT_NAME = 'Zionstand';
    process.env.BANK_TRANSFER_ACCOUNT_NUMBER = '0123456789';
    database.transaction.findMany.mockResolvedValue([row()]);
    database.transaction.findFirst.mockResolvedValue(null);
    database.transaction.updateMany.mockResolvedValue({ count: 1 });
    database.user.findUnique.mockResolvedValue({
      email: 'bursar@school.test',
      firstName: '<b>Ada</b>',
      isDeleted: false,
    });
    mail.sendMail.mockResolvedValue(true);
  });

  it.each([-3, 1])('does nothing %d days from the due date', async (days) => {
    await service.followUp(at(days));
    expect(database.transaction.updateMany).not.toHaveBeenCalled();
    expect(mail.sendMail).not.toHaveBeenCalled();
  });

  it('reminds once before the due date, with escaped names', async () => {
    await expect(service.followUp(at(-1))).resolves.toEqual({
      reminded: 1,
      closed: 0,
    });
    expect(firstMail().subject).toContain('due soon');
    expect(firstMail().html).toContain('0123456789');
    expect(firstMail().html).not.toContain('<b>Ada');
    database.transaction.findMany.mockResolvedValue([
      row({ remindedAt: at(-2).toISOString() }),
    ]);
    await service.followUp(at(-1));
    expect(mail.sendMail).toHaveBeenCalledTimes(1);
  });

  it('closes the invoice three days after the due date', async () => {
    await expect(service.followUp(at(3))).resolves.toEqual({
      reminded: 0,
      closed: 1,
    });
    const [call] = database.transaction.updateMany.mock.calls[0] as [
      { data: { status: string } },
    ];
    expect(call.data.status).toBe('Expired');
    expect(firstMail().html).toContain('already paid');
  });

  it('never emails a client who has since paid another way', async () => {
    database.transaction.findFirst.mockResolvedValue({ id: 'card' });
    await service.followUp(at(-1));
    expect(database.transaction.updateMany).not.toHaveBeenCalled();
    await service.followUp(at(3));
    expect(database.transaction.updateMany).toHaveBeenCalledTimes(1);
    expect(mail.sendMail).not.toHaveBeenCalled();
  });

  it('sends nothing when another instance claimed the invoice', async () => {
    database.transaction.updateMany.mockResolvedValue({ count: 0 });
    await service.followUp(at(-1));
    expect(mail.sendMail).not.toHaveBeenCalled();
  });

  it('retries the reminder the next day when the email fails', async () => {
    mail.sendMail.mockResolvedValue(false);
    await expect(service.followUp(at(-1))).resolves.toEqual({
      reminded: 0,
      closed: 0,
    });
    expect(database.transaction.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: { checkoutSnapshot: row().checkoutSnapshot },
      }),
    );
  });
});
