import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { notDeleted } from 'src/utils/prismaFilters';

// Single sign-in to the Staxis portal (domains, hosting, SSL, email). After a normal Staxis
// sign-in this signs a short-lived handoff token with PORTAL_SSO_SECRET, a secret shared only
// with the portal API, and returns the portal address to send the browser to. The portal checks
// it, links the person to an EXISTING portal account by verified email, and issues its own
// session. Nothing here changes a Staxis session, role, subscription or payment.
//
// The handoff goes in the URL fragment, so it never reaches a server log, and lives 60 seconds.
export const PORTAL_SSO_ISSUER = 'staxis-main';
export const PORTAL_SSO_AUDIENCE = 'staxis-portal-sso';
export const PORTAL_SSO_TTL_SEC = 60;

@Injectable()
export class PortalHandoffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  // Off (404) unless both settings exist, so deploying this changes nothing until they are set.
  private config() {
    const secret = process.env.PORTAL_SSO_SECRET;
    const url = process.env.PORTAL_URL;
    if (!secret || secret.length < 32 || !url) {
      throw new NotFoundException('Portal sign-in is not enabled');
    }
    const parsed = new URL(url);
    const local =
      parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (
      parsed.protocol !== 'https:' &&
      !(local && process.env.NODE_ENV !== 'production')
    ) {
      throw new NotFoundException('Portal sign-in is not enabled');
    }
    return { secret, origin: parsed.origin };
  }

  // For the web app to decide whether to show the menu item. Reveals nothing but on or off.
  isEnabled(): boolean {
    try {
      this.config();
      return true;
    } catch {
      return false;
    }
  }

  async createHandoff(userId: string): Promise<{ url: string }> {
    const { secret, origin } = this.config();
    const user = await this.prisma.user.findUnique({
      where: { id: userId, ...notDeleted() },
      select: {
        id: true,
        email: true,
        emailVerified: true,
        role: true,
        companyId: true,
      },
    });
    if (!user) throw new ForbiddenException('Account not found');
    // The portal links people by email, so only an email this person has proved is sent.
    if (!user.emailVerified) {
      throw new ForbiddenException({
        statusCode: 403,
        message: 'Verify your email before opening the portal',
        code: 'email_not_verified',
      });
    }
    const staff = user.role === 'ADMIN';
    if (!staff && !user.companyId) {
      throw new ForbiddenException({
        statusCode: 403,
        message: 'Finish setting up your company first',
        code: 'company_required',
      });
    }

    const token = this.jwt.sign(
      {
        kind: staff ? 'staff' : 'client',
        email: user.email.trim().toLowerCase(),
        // Staxis has no second step at sign-in today, so this is always false. The portal then
        // sends any account that uses two-factor there to its own staff login.
        mfa: false,
        ...(staff ? {} : { companyId: user.companyId }),
      },
      {
        secret,
        algorithm: 'HS256',
        expiresIn: PORTAL_SSO_TTL_SEC,
        issuer: PORTAL_SSO_ISSUER,
        audience: PORTAL_SSO_AUDIENCE,
        subject: user.id,
        jwtid: randomUUID(),
      },
    );
    return { url: `${origin}/sso#token=${token}` };
  }
}
