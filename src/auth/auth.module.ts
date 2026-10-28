import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { TokenService } from './token.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { LocalStrategy } from './strategies/local.strategies';
import { JwtStrategy } from './strategies/jwt.strategy';
import { AuthRateLimitService } from './auth-rate-limit.service';
import { AuthRateLimitGuard } from './guards/auth-rate-limit.guard';
import { EmailVerificationService } from './email-verification.service';

@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController],
  providers: [
    AuthRateLimitService,
    AuthRateLimitGuard,
    AuthService,
    EmailVerificationService,
    TokenService,
    JwtAuthGuard,
    LocalStrategy,
    JwtStrategy,
  ],
  exports: [TokenService, JwtAuthGuard, AuthRateLimitService],
})
export class AuthModule {}
