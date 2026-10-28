import { BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { EmailVerificationService } from './email-verification.service';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('src/mail/mail.service', () => ({ MailService: class {} }));

type Row = {
  id: string;
  email: string;
  firstName: string;
  emailVerified: boolean;
} | null;

const user = (over: Partial<NonNullable<Row>> = {}): Row => ({
  id: 'u1',
  email: 'Ada@Acme.ng',
  firstName: 'Ada',
  emailVerified: false,
  ...over,
});

function build(row: Row) {
  const findUnique = jest.fn().mockResolvedValue(row);
  const update = jest.fn().mockResolvedValue({});
  const sendMail = jest.fn().mockResolvedValue(true);
  const service = new EmailVerificationService(
    { user: { findUnique, update } } as never,
    new JwtService({}),
    { sendMail } as never,
  );
  return { service, findUnique, update, sendMail };
}

// The token out of the link in the email that was sent.
const tokenSent = (sendMail: jest.Mock): string => {
  const calls = sendMail.mock.calls as [{ html: string }][];
  const html = calls[0][0].html;
  const url = /href="([^"]*verify-email[^"]*)"/.exec(html)![1];
  return new URL(url).searchParams.get('token')!;
};

describe('EmailVerificationService', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'jwt-secret-for-tests-at-least-32-characters';
    process.env.FRONTEND_URL =
      'https://staxis.zionstand.com,http://localhost:3000';
  });

  it('mails a link to the first frontend address', async () => {
    const { service, sendMail } = build(user());
    expect(await service.send('u1')).toEqual({
      sent: true,
      alreadyVerified: false,
    });
    const calls = sendMail.mock.calls as [{ toEmail: string; html: string }][];
    const args = calls[0][0];
    expect(args.toEmail).toBe('Ada@Acme.ng');
    expect(args.html).toContain(
      'https://staxis.zionstand.com/verify-email?token=',
    );
  });

  it('does not mail someone who is already verified', async () => {
    const { service, sendMail } = build(user({ emailVerified: true }));
    expect(await service.send('u1')).toEqual({
      sent: false,
      alreadyVerified: true,
    });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('holds back a second email for a minute', async () => {
    const { service, sendMail } = build(user());
    await service.send('u1');
    expect((await service.send('u1')).sent).toBe(false);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('marks the email verified from the mailed link', async () => {
    const sender = build(user());
    await sender.service.send('u1');
    const token = tokenSent(sender.sendMail);

    const { service, update } = build(user());
    expect(await service.verify(token)).toEqual({ verified: true });
    expect(update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { emailVerified: true },
    });
  });

  it('accepts the link again without writing twice', async () => {
    const sender = build(user());
    await sender.service.send('u1');
    const token = tokenSent(sender.sendMail);
    const { service, update } = build(user({ emailVerified: true }));
    expect(await service.verify(token)).toEqual({ verified: true });
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses a link once the email on the account has changed', async () => {
    const sender = build(user());
    await sender.service.send('u1');
    const token = tokenSent(sender.sendMail);
    const { service, update } = build(user({ email: 'other@acme.ng' }));
    await expect(service.verify(token)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses a sign-in token, a wrong key, an expired link and junk', async () => {
    const { service, update } = build(user());
    const jwt = new JwtService({});
    const signIn = jwt.sign(
      { sub: 'u1', email: 'ada@acme.ng', purpose: 'verify-email' },
      { secret: process.env.JWT_SECRET, expiresIn: '1h' },
    );
    await expect(service.verify(signIn)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    const sender = build(user());
    await sender.service.send('u1');
    const good = tokenSent(sender.sendMail);
    process.env.JWT_SECRET = 'a-different-secret-at-least-32-characters-x';
    await expect(service.verify(good)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    await expect(service.verify('not-a-token')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses a link that has expired', async () => {
    const key = (
      build(user()).service as unknown as { key: () => string }
    ).key();
    const expired = new JwtService({}).sign(
      { purpose: 'verify-email', email: 'ada@acme.ng' },
      { secret: key, expiresIn: -10, subject: 'u1' },
    );
    await expect(build(user()).service.verify(expired)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
