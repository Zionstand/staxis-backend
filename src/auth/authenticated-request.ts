import type { AuthService } from './auth.service';

export type AuthenticatedUser = NonNullable<
  Awaited<ReturnType<AuthService['findUserById']>>
>;
export interface AuthenticatedRequest {
  user: AuthenticatedUser;
}
