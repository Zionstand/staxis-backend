import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { User } from 'generated/prisma/client';
import { JwtService } from '@nestjs/jwt';
import { plainToClass } from 'class-transformer';
import slugify from 'slugify';
import { OAuth2Client, type TokenPayload } from 'google-auth-library';
import { UserResponseDto } from './dto/user-response.dto';
import { PrismaService } from 'src/prisma/prisma.service';
import { notDeleted } from 'src/utils/prismaFilters';
import { RegisterUserDto } from './dto/register-user.dto';
import { WelcomeEmail } from 'emails/welcome-email';
import { ForgotPasswordEmail } from 'emails/forgot-password-email';
import { AdminNewSubscriberEmail } from 'emails/admin-new-subscriber-email';
import { MailService } from 'src/mail/mail.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NOTIFICATION_EVENTS } from 'src/notification/events/notification.events';
import {
  NotificationType,
  RecipientType,
} from 'src/notification/enums/notification-type.enum';

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  user: UserResponseDto;
  requiresTwoFactor?: boolean;
  tempToken?: string;
}

export interface JwtPayload {
  sub: string;
  email: string;
  isTwoFactorAuthenticated?: boolean;
  sessionVersion?: number;
}

// 30-day sessions: users stay logged in for 30 days of inactivity.
// Every refresh rotates the token, so active users never expire.
const SESSION_DURATION = '30d';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private mail: MailService,
    private eventEmitter: EventEmitter2,
  ) {}

  getAcronym(name?: string) {
    if (!name) return 'EMS';
    const words = name.trim().split(/\s+/);
    return words
      .slice(0, 3)
      .map((word) => word[0]?.toUpperCase())
      .join('');
  }

  generatePrefix(length = 4): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
  }

  // The cookie's Domain attribute is part of its identity: `accessToken` scoped
  // to `.zionstand.com` and `accessToken` scoped host-only to
  // `api-staxis.zionstand.com` are TWO cookies, both sent on every request.
  // cookie-parser keeps the first one in the header and drops the rest, so a
  // stale duplicate permanently shadows a freshly issued token — and, because
  // clearCookie also matches on domain, the app can't delete the one it didn't
  // write. That was an unrecoverable login loop escapable only by clearing site
  // data. Every writer must therefore agree on one scope: the Next.js Google
  // callback needs Domain set (frontend and API are different subdomains), so
  // COOKIE_DOMAIN is the canonical scope and both sides read it.
  private getCookieDomain(): string | undefined {
    return process.env.COOKIE_DOMAIN || undefined;
  }

  getCookieOptions() {
    const isProd = process.env.NODE_ENV === 'production';
    const domain = this.getCookieDomain();
    return {
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax' as const,
      path: '/',
      ...(domain ? { domain } : {}),
    };
  }

  // Scopes an auth cookie may exist under but that we no longer write. Cleared
  // alongside the canonical scope on every login/refresh/logout so browsers
  // still holding a pre-fix duplicate self-heal on their next auth request
  // instead of needing a manual "clear site data".
  getStaleCookieScopes() {
    const isProd = process.env.NODE_ENV === 'production';
    const base = {
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax' as const,
      path: '/',
    };
    // Canonical is domain-scoped → the stale twin is the host-only one. With no
    // COOKIE_DOMAIN configured we're already writing host-only and have no way
    // to name the other scope, so there is nothing to purge.
    return this.getCookieDomain() ? [base] : [];
  }

  // Access tokens are short-lived (15 min) — the axios interceptor refreshes
  // them silently so the user never notices.
  generateAccessToken(payload: JwtPayload): string {
    return this.jwtService.sign(payload, {
      secret: process.env.JWT_SECRET, // validated by JwtStrategy
      expiresIn: '15m',
    });
  }

  // Refresh tokens are long-lived (30 days) and rotated on every use.
  generateRefreshToken(payload: JwtPayload): string {
    return this.jwtService.sign(
      { ...payload, jti: randomUUID() },
      {
        secret: process.env.JWT_REFRESH_SECRET,
        expiresIn: SESSION_DURATION,
      },
    );
  }

  private hashRefreshToken(refreshToken: string): string {
    return `sha256:${createHash('sha256').update(refreshToken).digest('hex')}`;
  }

  async validateUser(email: string, password: string) {
    const user = await this.prisma.user.findUnique({
      where: { email, ...notDeleted() },
    });

    if (!user) return null;
    if (!user.password)
      throw new UnauthorizedException(
        'This account uses google sign-in. Please use "Continue with Google" button',
      );

    if (await bcrypt.compare(password, user.password)) {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Exclude credentials from the returned user.
      const { password, refreshToken, ...result } = user;
      return result;
    }

    return null;
  }

  async login(
    user: Pick<User, 'id' | 'email' | 'role' | 'sessionVersion'> &
      Partial<User>,
  ) {
    const previousVersion = user.sessionVersion ?? 0;
    const payload: JwtPayload = {
      email: user.email,
      sub: user.id,
      isTwoFactorAuthenticated: false,
      sessionVersion: previousVersion + 1,
    };

    const accessToken = this.generateAccessToken(payload);
    const refreshToken = this.generateRefreshToken(payload);

    // Each login owns a new session version, so delayed logout from the
    // previous login cannot revoke its replacement. The comparison also
    // rejects credentials validated before a password reset or logout.
    const saved = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        sessionVersion: previousVersion,
        ...notDeleted(),
      },
      data: {
        refreshToken: this.hashRefreshToken(refreshToken),
        sessionVersion: { increment: 1 },
      },
    });
    if (saved.count !== 1)
      throw new UnauthorizedException('Please sign in again');

    const adminRecord =
      user.role === 'ADMIN'
        ? await this.prisma.admin.findFirst({
            where: { userId: user.id },
            select: { position: true },
          })
        : null;

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      user: plainToClass(
        UserResponseDto,
        { ...user, adminPosition: adminRecord?.position ?? null },
        { excludeExtraneousValues: true },
      ),
    };
  }

  async register(registerUserDto: RegisterUserDto) {
    if (registerUserDto.password !== registerUserDto.confirmPassword)
      throw new ConflictException('Password do not match');

    const existingUser = await this.prisma.user.findUnique({
      where: { email: registerUserDto.email },
    });

    if (existingUser) throw new ConflictException('User already exists');

    const hashedPassword = await bcrypt.hash(registerUserDto.password, 10);

    const baseUsername = slugify(
      `${registerUserDto.firstName} ${registerUserDto.lastName}`,
    );
    let username = baseUsername;
    let counter = 1;

    while (await this.prisma.user.findUnique({ where: { username } })) {
      username = `${baseUsername}-${counter}`;
      counter++;
    }

    const user = await this.prisma.user.create({
      data: {
        firstName: registerUserDto.firstName,
        lastName: registerUserDto.lastName,
        email: registerUserDto.email,
        phoneNumber: registerUserDto.phoneNumber,
        password: hashedPassword,
        username,
        role: 'CLIENT',
      },
    });

    // Welcome email → new user
    await this.mail.sendMail({
      toEmail: user.email,
      toName: user.firstName,
      subject: `Welcome to Staxis, ${user.firstName}!`,
      html: WelcomeEmail({ firstName: user.firstName }),
    });

    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.ACCOUNT_CREATED,
      title: 'Welcome to Staxis!',
      message: `Hi ${user.firstName}, your account has been created successfully.`,
      userId: user.id,
      recipientType: RecipientType.USER,
    });

    // Admin notification → new registration
    await this.mail.sendAdminMail({
      subject: `New Staxis Registration — ${user.firstName} ${user.lastName}`,
      html: AdminNewSubscriberEmail({
        userFirstName: user.firstName,
        userLastName: user.lastName,
        userEmail: user.email,
        registeredAt: new Date(),
      }),
    });

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Exclude credentials from the returned user.
    const { password, refreshToken, ...result } = user;
    return this.login(result);
  }

  async registerAdmin(registerUserDto: RegisterUserDto) {
    if (registerUserDto.password !== registerUserDto.confirmPassword)
      throw new ConflictException('Password do not match');

    const existingUser = await this.prisma.user.findUnique({
      where: { email: registerUserDto.email },
    });

    if (existingUser) throw new ConflictException('User already exists');

    const hashedPassword = await bcrypt.hash(registerUserDto.password, 10);

    const baseUsername = slugify(
      `${registerUserDto.firstName} ${registerUserDto.lastName}`,
    );
    let username = baseUsername;
    let counter = 1;

    while (await this.prisma.user.findUnique({ where: { username } })) {
      username = `${baseUsername}-${counter}`;
      counter++;
    }

    const user = await this.prisma.user.create({
      data: {
        firstName: registerUserDto.firstName,
        lastName: registerUserDto.lastName,
        email: registerUserDto.email,
        phoneNumber: registerUserDto.phoneNumber,
        password: hashedPassword,
        username,
        // role: 'CLIENT',
        role: 'ADMIN',
      },
    });

    // Welcome email → new user
    // await this.mail.sendMail({
    //   toEmail: user.email,
    //   toName: user.firstName,
    //   subject: `Welcome to Staxis, ${user.firstName}!`,
    //   html: WelcomeEmail({ firstName: user.firstName }),
    // });

    // // Admin notification → new registration
    // await this.mail.sendAdminMail({
    //   subject: `New Staxis Registration — ${user.firstName} ${user.lastName}`,
    //   html: AdminNewSubscriberEmail({
    //     userFirstName: user.firstName,
    //     userLastName: user.lastName,
    //     userEmail: user.email,
    //     registeredAt: new Date(),
    //   }),
    // });

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Exclude credentials from the returned user.
    const { password, refreshToken, ...result } = user;
    return this.login(result);
  }

  async findUserById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id, ...notDeleted() },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        username: true,
        image: true,
        phoneNumber: true,
        createdAt: true,
        updatedAt: true,
        role: true,
        sessionVersion: true,
        onboardingCompleted: true,
        companyId: true,
        admin: { select: { position: true } },
      },
    });

    if (!user) throw new UnauthorizedException('Oops! User not found');

    const { admin, ...rest } = user;
    return { ...rest, adminPosition: admin?.position ?? null };
  }

  // Reserve a comparison before bcrypt work. Conditional increment shares the
  // budget of five failed guesses plus in-flight comparisons across both
  // endpoints, concurrent requests and servers.
  private async verifyRecoveryCode(otp: string, email: string) {
    const user = await this.prisma.user.findUnique({
      where: { email, ...notDeleted() },
    });
    const now = new Date();
    if (!user?.resetOTP || !user.resetOTPExpiry || user.resetOTPExpiry <= now)
      throw new UnauthorizedException('Invalid or expired OTP');
    const reserved = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        ...notDeleted(),
        resetOTP: user.resetOTP,
        resetOTPExpiry: { gt: now },
        resetOTPWindowStart: user.resetOTPWindowStart,
        resetOTPAttempts: { lt: 5 },
        sessionVersion: user.sessionVersion,
      },
      data: { resetOTPAttempts: { increment: 1 } },
    });
    if (reserved.count !== 1 || !(await bcrypt.compare(otp, user.resetOTP)))
      throw new UnauthorizedException('Invalid or expired OTP');
    return user;
  }

  async verifyCode(otp: string, email: string) {
    const user = await this.verifyRecoveryCode(otp, email);
    // Successful verification must leave room for the final reset. Release
    // only this challenge's reservation; a resend or a new window must not
    // have its attempts reduced by a stale verification completion.
    await this.prisma.user.updateMany({
      where: {
        id: user.id,
        ...notDeleted(),
        resetOTP: user.resetOTP,
        resetOTPWindowStart: user.resetOTPWindowStart,
        sessionVersion: user.sessionVersion,
        resetOTPAttempts: { gt: 0 },
      },
      data: { resetOTPAttempts: { decrement: 1 } },
    });
    return { message: 'OTP verification successful' };
  }

  async setNewPassword({
    email,
    otp,
    newPassword,
    confirmPassword,
  }: {
    email: string;
    otp: string;
    newPassword: string;
    confirmPassword: string;
  }) {
    if (newPassword !== confirmPassword)
      throw new BadRequestException('Passwords do not match');

    const user = await this.verifyRecoveryCode(otp, email);
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    // Consume precisely the verified challenge once; a resend or password
    // change while bcrypt runs cannot authorize this stale write.
    const changed = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        ...notDeleted(),
        resetOTP: user.resetOTP,
        resetOTPExpiry: { gt: new Date() },
        sessionVersion: user.sessionVersion,
      },
      data: {
        password: hashedPassword,
        resetOTP: null,
        resetOTPExpiry: null,
        refreshToken: null,
        sessionVersion: { increment: 1 },
      },
    });
    if (changed.count !== 1)
      throw new UnauthorizedException('Invalid or expired OTP');

    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.PASSWORD_RESET_COMPLETED,
      title: 'Password Reset Successful',
      message: 'Your password has been reset successfully.',
      userId: user.id,
      recipientType: RecipientType.USER,
    });

    return { message: 'Password reset successfully.' };
  }

  async sendPasswordResetOTP(email: string) {
    const response = {
      message:
        'If an account exists, a password reset code will be sent to your email.',
    };
    const user = await this.prisma.user.findUnique({
      where: { email, ...notDeleted() },
    });
    const otp = randomInt(100000, 1000000).toString();
    // Do the same hash work for missing and throttled accounts.
    const hashedOTP = await bcrypt.hash(otp, 10);
    if (!user) return response;
    const now = new Date();
    const newWindow =
      !user.resetOTPWindowStart || +user.resetOTPWindowStart <= +now - 3600000;
    if (
      (!newWindow && user.resetOTPRequestCount >= 3) ||
      (user.resetOTPSentAt && +user.resetOTPSentAt > +now - 60000)
    )
      return response;

    const reserved = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        ...notDeleted(),
        sessionVersion: user.sessionVersion,
        resetOTPWindowStart: user.resetOTPWindowStart,
        resetOTPRequestCount: user.resetOTPRequestCount,
        resetOTPSentAt: user.resetOTPSentAt,
      },
      data: {
        resetOTP: hashedOTP,
        resetOTPExpiry: new Date(+now + 10 * 60 * 1000),
        resetOTPSentAt: now,
        ...(newWindow
          ? {
              resetOTPWindowStart: now,
              resetOTPRequestCount: 1,
              resetOTPAttempts: 0,
            }
          : { resetOTPRequestCount: { increment: 1 } }),
      },
    });
    if (reserved.count !== 1) return response;

    this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
      type: NotificationType.PASSWORD_RESET_REQUESTED,
      title: 'Password Reset Requested',
      message: 'A password reset OTP was sent to your email.',
      userId: user.id,
      recipientType: RecipientType.USER,
    });

    await this.mail.sendMail({
      toEmail: email,
      toName: user.firstName,
      subject: `Your Staxis Password Reset Code`,
      html: ForgotPasswordEmail({ firstName: user.firstName, otp }),
    });

    return response;
  }

  // ── Logout ───────────────────────────────────────────────────────────────
  // Verify the JWT to get the user ID directly (O(1), no full-table scan).
  // We allow expired tokens so logout still works after long inactivity.
  async logout(refreshToken: string) {
    try {
      const payload = this.jwtService.verify<JwtPayload>(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
        ignoreExpiration: true,
      });

      await this.prisma.user.updateMany({
        where: { id: payload.sub, sessionVersion: payload.sessionVersion ?? 0 },
        data: { refreshToken: null, sessionVersion: { increment: 1 } },
      });
    } catch {
      // Malformed / tampered token — ignore, cookies are cleared by controller
    }

    return { message: 'User logged out' };
  }

  // ── Token refresh ─────────────────────────────────────────────────────────
  // 1. Verify the refresh token JWT (checks signature + expiry)
  // 2. Fetch the user by the ID in the payload — O(1) lookup
  // 3. Confirm the stored DB token matches the incoming one (detects reuse after rotation)
  // 4. Rotate: issue a fresh access token (JWT_SECRET) + refresh token (JWT_REFRESH_SECRET)
  async refreshTokens(refreshToken: string) {
    // Step 1 — validate the JWT itself
    let payload: JwtPayload;
    try {
      payload = this.jwtService.verify<JwtPayload>(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });
    } catch {
      return null; // expired or tampered
    }

    // Step 2 — load the user by ID embedded in the token
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub, ...notDeleted() },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        onboardingCompleted: true,
        refreshToken: true,
        sessionVersion: true,
        admin: { select: { position: true } },
      },
    });

    if (
      !user ||
      !user.refreshToken ||
      (payload.sessionVersion ?? 0) !== user.sessionVersion
    ) {
      return null; // deleted user or already logged out
    }

    // Legacy plaintext records upgrade on rotation, without forcing sign-in.
    const expectedToken = user.refreshToken.startsWith('sha256:')
      ? this.hashRefreshToken(refreshToken)
      : refreshToken;
    if (user.refreshToken !== expectedToken) {
      // This token has already been rotated away (either genuine reuse, or —
      // far more commonly — a benign race: the same user has two tabs open,
      // both access tokens expired around the same moment, and the other tab
      // already refreshed a few milliseconds earlier, replacing the stored
      // token with a newer one. We used to wipe `refreshToken` to null here
      // as "revoke all sessions", but that punished the second tab's request
      // by nuking the OTHER (perfectly valid, already-rotated) session too —
      // logging the user out everywhere until they cleared cookies, even
      // though nothing was actually wrong. Just fail this one request; the
      // session that holds the current token keeps working.
      return null;
    }

    // Step 4 — rotate tokens
    const newPayload: JwtPayload = {
      sub: user.id,
      email: user.email,
      sessionVersion: user.sessionVersion,
    };
    const accessToken = this.generateAccessToken(newPayload); // JWT_SECRET
    const newRefreshToken = this.generateRefreshToken(newPayload); // JWT_REFRESH_SECRET

    const rotated = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        refreshToken: user.refreshToken,
        sessionVersion: user.sessionVersion,
        ...notDeleted(),
      },
      data: { refreshToken: this.hashRefreshToken(newRefreshToken) },
    });
    if (rotated.count !== 1) return null;

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Exclude the stored credential digest from the response.
    const { refreshToken: _omit, admin, ...safeUser } = user;
    return {
      accessToken,
      newRefreshToken,
      user: { ...safeUser, adminPosition: admin?.position ?? null },
    };
  }

  // Expose session duration in ms so the controller can set consistent cookie maxAge
  getSessionMs(): number {
    return SESSION_MS;
  }

  // ── Cloudflare Turnstile ──────────────────────────────────────────────────
  // Verifies a Turnstile challenge token with Cloudflare's siteverify API.
  // Throws UnauthorizedException if the token is missing, invalid, or expired.
  async verifyTurnstile(token: string | undefined) {
    if (!token) throw new UnauthorizedException('CAPTCHA token is required');

    const res = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: process.env.TURNSTILE_SECRET_KEY,
          response: token,
        }),
      },
    );

    const data = (await res.json()) as { success: boolean };
    if (!data.success) {
      throw new UnauthorizedException('CAPTCHA verification failed');
    }
  }

  // ── Google OAuth ──────────────────────────────────────────────────────────
  // Web (authorization-code flow): the browser returns a one-time `code` which
  // we exchange using the confidential web client (id + secret) for an ID token.
  async googleExchange(code: string, redirectUri: string) {
    const oauthClient = new OAuth2Client(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      redirectUri,
    );

    const { tokens } = await oauthClient.getToken(code);
    oauthClient.setCredentials(tokens);

    const ticket = await oauthClient.verifyIdToken({
      idToken: tokens.id_token!,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    return this.upsertGoogleUser(ticket.getPayload());
  }

  // Native (iOS/Android): the device signs in on-device via the Google SDK and
  // hands us the resulting ID token directly — no code, no secret. We just
  // verify the token's signature + audience and upsert the same way.
  async googleIdTokenLogin(idToken: string) {
    const oauthClient = new OAuth2Client();
    const ticket = await oauthClient.verifyIdToken({
      idToken,
      audience: this.googleAudiences(),
    });

    return this.upsertGoogleUser(ticket.getPayload());
  }

  // Accepted `aud` values for a Google ID token. The native SDK is configured
  // with the web client id as its serverClientId, so tokens are normally minted
  // for the web client; the iOS/Android client ids are accepted too in case a
  // platform mints a token for its own client.
  private googleAudiences(): string[] {
    return [
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_IOS_CLIENT_ID,
      process.env.GOOGLE_ANDROID_CLIENT_ID,
    ].filter(Boolean) as string[];
  }

  // Links/creates a user from a verified Google profile, then issues a session.
  // Shared by both the web code flow and the native ID-token flow.
  private async upsertGoogleUser(payload: TokenPayload | undefined) {
    if (!payload || !payload.email) {
      throw new UnauthorizedException('Google did not return a valid profile');
    }
    if (payload.email_verified !== true) {
      throw new UnauthorizedException('Google account email is not verified');
    }

    const { sub: googleId, email, given_name, family_name, picture } = payload;

    // Find existing user by googleId or email (account linking)
    let user = await this.prisma.user.findFirst({
      where: {
        OR: [{ googleId }, { email }],
        ...notDeleted(),
      },
    });

    if (user) {
      // Link the Google account if this was a password-only user
      if (!user.googleId) {
        user = await this.prisma.user.update({
          where: { id: user.id },
          data: { googleId, provider: 'google', image: user.image ?? picture },
        });
      }
    } else {
      // New user — generate a unique username and create the account
      const firstName = given_name ?? email.split('@')[0];
      const lastName = family_name ?? '';
      let baseUsername = slugify(`${firstName} ${lastName}`.trim(), {
        lower: true,
        strict: true,
      });
      if (!baseUsername) baseUsername = email.split('@')[0];
      let username = baseUsername;
      let counter = 1;
      while (await this.prisma.user.findUnique({ where: { username } })) {
        username = `${baseUsername}-${counter}`;
        counter++;
      }

      user = await this.prisma.user.create({
        data: {
          firstName,
          lastName,
          email,
          googleId,
          provider: 'google',
          image: picture,
          username,
          role: 'CLIENT',
          emailVerified: true,
        },
      });

      this.eventEmitter.emit(NOTIFICATION_EVENTS.EMIT, {
        type: NotificationType.ACCOUNT_CREATED,
        title: 'Welcome to Staxis!',
        message: `Hi ${user.firstName}, your account has been created via Google.`,
        userId: user.id,
        recipientType: RecipientType.USER,
      });

      // Welcome email for new Google-registered users
      await this.mail.sendMail({
        toEmail: user.email,
        toName: user.firstName,
        subject: `Welcome to Staxis, ${user.firstName}!`,
        html: WelcomeEmail({ firstName: user.firstName }),
      });

      await this.mail.sendAdminMail({
        subject: `New Staxis Registration — ${user.firstName} ${user.lastName}`,
        html: AdminNewSubscriberEmail({
          userFirstName: user.firstName,
          userLastName: user.lastName,
          userEmail: user.email,
          registeredAt: new Date(),
        }),
      });
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Exclude credentials from the returned user.
    const { password: _pw, refreshToken: _rt, ...safeUser } = user;
    return this.login(safeUser);
  }
}
