import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHmac } from 'node:crypto';
import { VerifyEmail } from 'emails/verify-email';
import { MailService } from 'src/mail/mail.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { notDeleted } from 'src/utils/prismaFilters';

const PURPOSE = 'verify-email';
const TTL = '24h';
const RESEND_COOLDOWN_MS = 60_000;

// Proves a person controls the inbox of the email on their account. The portal sign-in link
// trusts `emailVerified`, so only a link that was mailed to that address can set it.
@Injectable()
export class EmailVerificationService {
  private readonly log = new Logger(EmailVerificationService.name);
  private readonly lastSent = new Map<string, number>();

  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
    private mail: MailService,
  ) {}

  // A key of its own, derived from JWT_SECRET, so a verification link can never be accepted
  // as a sign-in token, and a sign-in token can never verify an email.
  private key(): string {
    const base = process.env.JWT_SECRET;
    if (!base) throw new Error('JWT_SECRET is not set');
    return createHmac('sha256', base).update(`staxis:${PURPOSE}`).digest('hex');
  }

  private link(token: string): string {
    const origin = (process.env.FRONTEND_URL ?? '').split(',')[0].trim();
    return `${origin.replace(/\/+$/, '')}/verify-email?token=${encodeURIComponent(token)}`;
  }

  async send(
    userId: string,
  ): Promise<{ sent: boolean; alreadyVerified: boolean }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId, ...notDeleted() },
      select: { id: true, email: true, firstName: true, emailVerified: true },
    });
    if (!user) return { sent: false, alreadyVerified: false };
    if (user.emailVerified) return { sent: false, alreadyVerified: true };

    const last = this.lastSent.get(user.id) ?? 0;
    if (Date.now() - last < RESEND_COOLDOWN_MS) {
      return { sent: false, alreadyVerified: false };
    }
    this.lastSent.set(user.id, Date.now());

    const token = this.jwt.sign(
      { purpose: PURPOSE, email: user.email.trim().toLowerCase() },
      { secret: this.key(), expiresIn: TTL, subject: user.id },
    );
    const sent = await this.mail.sendMail({
      toEmail: user.email,
      toName: user.firstName,
      subject: 'Verify your email for Staxis',
      html: VerifyEmail({
        firstName: user.firstName,
        verifyUrl: this.link(token),
      }),
    });
    if (!sent) this.log.warn(`Verification email not sent for ${user.id}`);
    return { sent, alreadyVerified: false };
  }

  async verify(token: string): Promise<{ verified: true }> {
    const invalid = () =>
      new BadRequestException('This link has expired or is not valid');
    let payload: { sub?: string; purpose?: string; email?: string };
    try {
      payload = this.jwt.verify(token, { secret: this.key() });
    } catch {
      throw invalid();
    }
    if (payload.purpose !== PURPOSE || !payload.sub || !payload.email) {
      throw invalid();
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub, ...notDeleted() },
      select: { id: true, email: true, emailVerified: true },
    });
    // A link only counts for the address it was sent to. If the email on the account has
    // changed since, the link is dead.
    if (!user || user.email.trim().toLowerCase() !== payload.email) {
      throw invalid();
    }
    if (!user.emailVerified) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { emailVerified: true },
      });
    }
    return { verified: true };
  }
}
