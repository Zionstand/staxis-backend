import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Request,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { EmailVerificationService } from './email-verification.service';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { Public } from 'src/decorators/public.decorator';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { LocalAuthGuard } from './guards/local-auth.guard';
import type { Response, Request as ExpressRequest } from 'express';
import { RegisterUserDto } from './dto/register-user.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { VerifyCodeDto } from './dto/verify-code.dto';
import { SetNewPasswordDto } from './dto/set-new-password.dto';
import { AuthRateLimitGuard } from './guards/auth-rate-limit.guard';

@Controller('auth')
@SkipSubscriptionCheck()
@UseGuards(AuthRateLimitGuard)
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly emailVerification: EmailVerificationService,
  ) {}

  private refreshCredential(req: ExpressRequest): string | undefined {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const body = req.body as Record<string, unknown> | undefined;
    const token = cookies?.refreshToken || body?.refreshToken;
    return typeof token === 'string' ? token : undefined;
  }

  // Server-side limits protect every client before credential checks. A web
  // client's optional Turnstile proof is still verified when supplied; no
  // bundled client credential grants an abuse-control exemption.

  // Every auth cookie write goes through here. Issuing a token without also
  // purging the stale scopes leaves a same-named duplicate in the browser that
  // shadows the token we just issued (see AuthService.getCookieOptions) — the
  // user then looks logged out no matter how many times they sign in.
  private setAuthCookies(
    res: Response,
    accessToken: string,
    refreshToken: string,
  ) {
    this.clearStaleAuthCookies(res);

    const cookieOptions = this.authService.getCookieOptions();
    const sessionMs = this.authService.getSessionMs(); // 30 days

    // The refresh token cookie lives for the full 30-day session. The access
    // token cookie also gets a 30-day maxAge so the browser never drops it
    // early — but the JWT inside expires in 15 min, triggering a silent refresh
    // via the axios interceptor.
    res.cookie('refreshToken', refreshToken, {
      ...cookieOptions,
      maxAge: sessionMs,
    });

    res.cookie('accessToken', accessToken, {
      ...cookieOptions,
      maxAge: sessionMs,
    });
  }

  private clearStaleAuthCookies(res: Response) {
    for (const scope of this.authService.getStaleCookieScopes()) {
      res.clearCookie('refreshToken', scope);
      res.clearCookie('accessToken', scope);
    }
  }

  private clearAuthCookies(res: Response) {
    const cookieOptions = this.authService.getCookieOptions();
    res.clearCookie('refreshToken', cookieOptions);
    res.clearCookie('accessToken', cookieOptions);
    this.clearStaleAuthCookies(res);
  }

  @Public()
  @UseGuards(LocalAuthGuard)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Request()
    req: ExpressRequest<
      Record<string, string>,
      unknown,
      { turnstileToken?: string }
    > & { user: Parameters<AuthService['login']>[0] },
    @Res() res: Response,
  ) {
    if (req.body?.turnstileToken) {
      await this.authService.verifyTurnstile(req.body?.turnstileToken);
    }

    const { access_token, refresh_token, user } = await this.authService.login(
      req.user,
    );

    this.setAuthCookies(res, access_token, refresh_token);

    // Cookies handle auth for the web app; mobile/native clients can't use
    // them, so also return the tokens directly for storage in SecureStore.
    return res.json({
      user,
      message: `Welcome back, ${user.firstName}`,
      access_token,
      refresh_token,
    });
  }

  @Public()
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  async registerUser(
    @Body() registerUser: RegisterUserDto,
    @Res() res: Response,
  ) {
    if (registerUser.turnstileToken) {
      await this.authService.verifyTurnstile(registerUser.turnstileToken);
    }

    const { access_token, refresh_token, user } =
      await this.authService.register(registerUser);

    this.setAuthCookies(res, access_token, refresh_token);

    // The welcome email is already sent; this one asks them to confirm the address. A failed
    // send never blocks sign-up, they can ask for another from the portal link.
    void this.emailVerification.send(user.id).catch(() => undefined);

    return res.json({
      user,
      message: `Welcome to Staxis, ${user.firstName}`,
      access_token,
      refresh_token,
    });
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: ExpressRequest, @Res() res: Response) {
    // Web clients store the refresh token in a cookie; mobile clients send it
    // in the body since they have no cookie jar.
    const refreshToken = this.refreshCredential(req);
    if (refreshToken) {
      await this.authService.logout(refreshToken);
    }

    this.clearAuthCookies(res);

    return res.json({ message: "You've been logged out successfully" });
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  async verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.emailVerification.verify(dto.token);
  }

  // A signed-in person asks for a new verification email. Allowed on a lapsed subscription:
  // verifying an address is not a gated feature.
  @UseGuards(JwtAuthGuard)
  @SkipSubscriptionCheck()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  async resendVerification(
    @Req() req: ExpressRequest & { user: { id: string } },
  ) {
    return this.emailVerification.send(req.user.id);
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  async forgotPassword(@Body() forgotPasswordDto: ForgotPasswordDto) {
    if (forgotPasswordDto.turnstileToken) {
      await this.authService.verifyTurnstile(forgotPasswordDto.turnstileToken);
    }
    return this.authService.sendPasswordResetOTP(forgotPasswordDto.email);
  }

  @Public()
  @Post('verify-code')
  @HttpCode(HttpStatus.OK)
  async verifyCode(@Body() verifyCodeDto: VerifyCodeDto) {
    return this.authService.verifyCode(verifyCodeDto.otp, verifyCodeDto.email);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Req() req: ExpressRequest, @Res() res: Response) {
    // Web clients send the refresh token via its dedicated cookie (never the
    // access token cookie — they serve completely different purposes).
    // Mobile/native clients have no cookie jar, so they send it in the body.
    const refreshToken = this.refreshCredential(req);

    if (!refreshToken) {
      return res
        .status(HttpStatus.UNAUTHORIZED)
        .json({ message: 'No refresh token found' });
    }

    const result = await this.authService.refreshTokens(refreshToken);

    if (!result) {
      // Refresh token expired, revoked, or detected as reused — force login.
      // Clears every scope: if the token that failed was a stale duplicate, the
      // one shadowing the good cookie is exactly what has to go.
      this.clearAuthCookies(res);
      return res
        .status(HttpStatus.UNAUTHORIZED)
        .json({ message: 'Session expired. Please log in again.' });
    }

    const { accessToken, newRefreshToken, user } = result;

    // Rotate both cookies — the new refresh token resets the 30-day window
    this.setAuthCookies(res, accessToken, newRefreshToken);

    return res.json({
      user,
      access_token: accessToken,
      refresh_token: newRefreshToken,
    });
  }

  @Public()
  @Post('set-new-password')
  @HttpCode(HttpStatus.OK)
  async setNewPassword(@Body() newPasswordDto: SetNewPasswordDto) {
    return this.authService.setNewPassword({
      email: newPasswordDto.email,
      otp: newPasswordDto.otp,
      newPassword: newPasswordDto.newPassword,
      confirmPassword: newPasswordDto.confirmPassword,
    });
  }

  @Public()
  @Post('google/exchange')
  @HttpCode(HttpStatus.OK)
  async googleExchange(@Body() body: { code: string; redirectUri: string }) {
    if (!body.code || !body.redirectUri) {
      throw new BadRequestException('code and redirectUri are required');
    }

    const { access_token, refresh_token, user } =
      await this.authService.googleExchange(body.code, body.redirectUri);

    // Return tokens in the body — the Next.js callback route sets the cookies
    // directly on the browser response using response.cookies.set(), which is
    // more reliable than forwarding Set-Cookie headers across a server fetch.
    return { user, access_token, refresh_token };
  }

  // Native iOS/Android sign-in: the mobile app authenticates on-device with the
  // Google SDK and posts the resulting ID token here. No cookie jar on native,
  // so tokens are returned in the body for storage in SecureStore.
  @Public()
  @Post('google/id-token')
  @HttpCode(HttpStatus.OK)
  async googleIdToken(@Body() body: { idToken: string }) {
    if (!body.idToken) {
      throw new BadRequestException('idToken is required');
    }

    const { access_token, refresh_token, user } =
      await this.authService.googleIdTokenLogin(body.idToken);

    return { user, access_token, refresh_token };
  }
}
