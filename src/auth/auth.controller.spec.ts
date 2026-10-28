import { AuthController } from './auth.controller';
import { EmailVerificationService } from './email-verification.service';
import { AuthService } from './auth.service';

describe('AuthController recovery boundary', () => {
  const auth = {
    verifyTurnstile: jest.fn(),
    sendPasswordResetOTP: jest.fn(),
    verifyCode: jest.fn(),
  };
  const controller = new AuthController(
    auth as unknown as AuthService,
    {} as unknown as EmailVerificationService,
  );

  beforeEach(() => jest.resetAllMocks());

  it('checks a supplied challenge before requesting recovery mail', async () => {
    auth.sendPasswordResetOTP.mockResolvedValue({
      message: 'Check your email',
    });
    await expect(
      controller.forgotPassword({
        email: 'a@example.test',
        turnstileToken: 'proof',
      }),
    ).resolves.toEqual({ message: 'Check your email' });
    expect(auth.verifyTurnstile).toHaveBeenCalledWith('proof');
    expect(auth.sendPasswordResetOTP).toHaveBeenCalledWith('a@example.test');
    expect(auth.verifyTurnstile.mock.invocationCallOrder[0]).toBeLessThan(
      auth.sendPasswordResetOTP.mock.invocationCallOrder[0],
    );
  });

  it('does not request recovery mail when the challenge fails', async () => {
    auth.verifyTurnstile.mockRejectedValue(new Error('Invalid challenge'));
    await expect(
      controller.forgotPassword({
        email: 'a@example.test',
        turnstileToken: 'bad',
      }),
    ).rejects.toThrow('Invalid challenge');
    expect(auth.sendPasswordResetOTP).not.toHaveBeenCalled();
  });

  it('passes both the code and account to verification', async () => {
    auth.verifyCode.mockResolvedValue({ valid: true });
    await expect(
      controller.verifyCode({ email: 'a@example.test', otp: '123456' }),
    ).resolves.toEqual({ valid: true });
    expect(auth.verifyCode).toHaveBeenCalledWith('123456', 'a@example.test');
  });
});
