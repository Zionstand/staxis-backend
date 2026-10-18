import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthService, JwtPayload } from '../auth.service';

import { Injectable, UnauthorizedException } from '@nestjs/common';

const cookieExtractor = (
  req: { cookies?: Record<string, unknown> } | undefined,
): string | null => {
  const token = req?.cookies?.['accessToken'];
  return typeof token === 'string' ? token : null;
};

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private authService: AuthService) {
    super({
      // Web clients send the access token via an HTTP-only cookie; mobile/native
      // clients can't rely on cookies, so fall back to an Authorization: Bearer header.
      jwtFromRequest: ExtractJwt.fromExtractors([
        cookieExtractor,
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey: process.env.JWT_SECRET!,
    });
  }

  async validate(payload: JwtPayload) {
    const user = await this.authService.findUserById(payload.sub);

    if (!user) throw new UnauthorizedException('Oops! User not found');
    if ((payload.sessionVersion ?? 0) !== user.sessionVersion) {
      throw new UnauthorizedException('Session has been revoked');
    }

    return user;
  }
}
