import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { AuditService } from 'src/audit/audit.service';
import { AuthService } from 'src/auth/auth.service';
import { ContactService } from 'src/contact/contact.service';
import { MailService } from 'src/mail/mail.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { RevalidateService } from 'src/revalidate/revalidate.service';
import { primaryFrontendUrl } from 'src/utils/frontend-url';

jest.mock('src/prisma/prisma.service', () => ({ PrismaService: class {} }));

describe('Phase 1 security & utility hardening regressions', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...savedEnv };
  });

  describe('primaryFrontendUrl()', () => {
    it('extracts and trims the first origin from comma-separated FRONTEND_URL without trailing slashes', () => {
      process.env.FRONTEND_URL =
        '  https://staxis.zionstand.com/ , https://www.staxis.zionstand.com ';
      expect(primaryFrontendUrl()).toBe('https://staxis.zionstand.com');
    });

    it('falls back cleanly when FRONTEND_URL is empty or unset', () => {
      delete process.env.FRONTEND_URL;
      expect(primaryFrontendUrl()).toBe('https://staxis.zionstand.com');
      expect(primaryFrontendUrl('https://fallback.test/')).toBe(
        'https://fallback.test',
      );
    });
  });

  describe('AuditService CSV formula neutralization & HTML escaping', () => {
    it('neutralizes CSV formula injection prefixes (=, +, -, @, tab, CR)', async () => {
      const prisma = {
        auditSubmission: {
          findMany: jest.fn().mockResolvedValue([
            {
              name: '=CMD()|" /C calc"!A0',
              email: 'lead@example.test',
              company: '@SUM(A1:A2)',
              role: '-2+3',
              teamSize: '10',
              phone: '+2348012345678',
              industry: '\tFintech',
              painPoint: '\rSlow IT',
              totalScore: 4,
              maxScore: 10,
              followUpStatus: 'NEW',
              recommendations: [],
              createdAt: new Date('2026-01-01T00:00:00.000Z'),
            },
          ]),
        },
      };
      const service = new AuditService(
        prisma as unknown as PrismaService,
        { sendMail: jest.fn() } as unknown as MailService,
      );

      const csv = await service.exportSubmissionsCsv();
      const lines = csv.split('\n');
      expect(lines).toHaveLength(2);
      const dataRow = lines[1];
      expect(dataRow).toContain(`"'=CMD()|"" /C calc""!A0"`);
      expect(dataRow).toContain(`'@SUM(A1:A2)`);
      expect(dataRow).toContain(`'-2+3`);
      expect(dataRow).toContain(`'+2348012345678`);
      expect(dataRow).toContain(`'\tFintech`);
      expect(dataRow).toContain(`"'\rSlow IT"`);
    });

    it('HTML-escapes audit result email fields, omits null company, and uses primaryFrontendUrl()', async () => {
      process.env.FRONTEND_URL =
        'https://staxis.zionstand.com,https://preview.zionstand.com';
      const mail = { sendMail: jest.fn().mockResolvedValue(true) };
      const service = new AuditService(
        {} as PrismaService,
        mail as unknown as MailService,
      );

      const sendFn = Reflect.get(service, 'sendAuditResultsEmail') as (
        sub: unknown,
      ) => Promise<void>;

      await sendFn.call(service, {
        name: '<script>alert("xss")</script>',
        email: 'lead@example.test',
        company: null,
        totalScore: 5,
        maxScore: 10,
        recommendations: [
          {
            label: 'High <img src=x onerror=1>',
            scorePct: 50,
            track: { title: 'IT & <Security>' },
            plan: { name: 'Growth "Pro"' },
          },
        ],
      });

      expect(mail.sendMail).toHaveBeenCalledTimes(1);
      const { html } = (mail.sendMail.mock.calls as [{ html: string }][])[0][0];
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('<img src=x');
      expect(html).not.toContain('<strong>null</strong>');
      expect(html).toContain(
        '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;',
      );
      expect(html).toContain('IT &amp; &lt;Security&gt;');
      expect(html).toContain('Growth &quot;Pro&quot;');
      expect(html).toContain(
        'Based on your responses, here is a summary of your technology audit results.',
      );
      expect(html).toContain(
        'href="https://staxis.zionstand.com/auth?tab=register"',
      );
      expect(html).not.toContain('preview.zionstand.com');
    });
  });

  describe('ContactService Turnstile fail-closed', () => {
    const validDto = {
      name: 'Ada Lovelace',
      email: 'ada@example.test',
      message: 'We need managed IT support for our Lagos office.',
      turnstileToken: 'test-token',
    };

    it('rejects with BadRequestException on network failure when TURNSTILE_SECRET_KEY is configured', async () => {
      process.env.TURNSTILE_SECRET_KEY = 'secret-key';
      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNRESET'));

      const prisma = { contactMessage: { create: jest.fn() } };
      const service = new ContactService(
        prisma as unknown as PrismaService,
        { sendAdminMail: jest.fn() } as unknown as MailService,
        new EventEmitter2(),
      );

      await expect(service.submit(validDto)).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.contactMessage.create).not.toHaveBeenCalled();
    });

    it('rejects with BadRequestException on non-OK HTTP response from Turnstile', async () => {
      process.env.TURNSTILE_SECRET_KEY = 'secret-key';
      jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: false,
        status: 502,
        json: jest.fn(),
      } as unknown as Response);

      const prisma = { contactMessage: { create: jest.fn() } };
      const service = new ContactService(
        prisma as unknown as PrismaService,
        { sendAdminMail: jest.fn() } as unknown as MailService,
        new EventEmitter2(),
      );

      await expect(service.submit(validDto)).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.contactMessage.create).not.toHaveBeenCalled();
    });

    it('rejects with BadRequestException on malformed JSON from Turnstile', async () => {
      process.env.TURNSTILE_SECRET_KEY = 'secret-key';
      jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockRejectedValue(new SyntaxError('Unexpected token')),
      } as unknown as Response);

      const prisma = { contactMessage: { create: jest.fn() } };
      const service = new ContactService(
        prisma as unknown as PrismaService,
        { sendAdminMail: jest.fn() } as unknown as MailService,
        new EventEmitter2(),
      );

      await expect(service.submit(validDto)).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.contactMessage.create).not.toHaveBeenCalled();
    });
  });

  describe('AuthService sameSite: lax cookies & Google OAuth email_verified', () => {
    it('returns sameSite: "lax" in production for both canonical and stale cookie scopes', () => {
      process.env.NODE_ENV = 'production';
      process.env.COOKIE_DOMAIN = '.zionstand.com';

      const service = new AuthService(
        {} as PrismaService,
        new JwtService(),
        {} as MailService,
        new EventEmitter2(),
      );

      expect(service.getCookieOptions()).toEqual({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        domain: '.zionstand.com',
      });
      expect(service.getStaleCookieScopes()).toEqual([
        {
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/',
        },
      ]);
    });

    it('rejects Google OAuth profiles where email_verified is not true', async () => {
      const prisma = { user: { findFirst: jest.fn(), create: jest.fn() } };
      const service = new AuthService(
        prisma as unknown as PrismaService,
        new JwtService(),
        {} as MailService,
        new EventEmitter2(),
      );

      const upsertFn = Reflect.get(service, 'upsertGoogleUser') as (
        payload: Record<string, unknown>,
      ) => Promise<unknown>;

      await expect(
        upsertFn.call(service, {
          sub: 'google-123',
          email: 'victim@example.test',
          email_verified: false,
        }),
      ).rejects.toThrow(UnauthorizedException);

      await expect(
        upsertFn.call(service, {
          sub: 'google-123',
          email: 'victim@example.test',
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(prisma.user.findFirst).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });
  });

  describe('RevalidateService Contract 2', () => {
    it('strictly no-ops when FRONTEND_REVALIDATE_URL or REVALIDATE_SECRET is unset', async () => {
      delete process.env.FRONTEND_REVALIDATE_URL;
      delete process.env.REVALIDATE_SECRET;
      const fetchSpy = jest.spyOn(global, 'fetch');

      const service = new RevalidateService();
      await expect(
        service.send({ tags: ['plans'], paths: ['/pricing'] }),
      ).resolves.toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('sends POST with x-revalidate-secret and deduplicated tags/paths, and never throws on errors', async () => {
      process.env.FRONTEND_REVALIDATE_URL =
        'https://staxis.zionstand.com/api/revalidate';
      process.env.REVALIDATE_SECRET = 'super-secret-token-32-chars-minimum';

      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
      } as unknown as Response);

      const service = new RevalidateService();
      await expect(
        service.send({
          tags: ['plans', 'solutions', 'plans'],
          paths: ['/', '/pricing', '/solutions'],
        }),
      ).resolves.toBe(true);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe('https://staxis.zionstand.com/api/revalidate');
      expect(init).toMatchObject({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-revalidate-secret': 'super-secret-token-32-chars-minimum',
        },
        body: JSON.stringify({
          tags: ['plans', 'solutions'],
          paths: ['/', '/pricing', '/solutions'],
        }),
      });

      fetchSpy.mockRejectedValueOnce(new Error('network down'));
      await expect(service.send({ tags: ['blog'] })).resolves.toBe(false);
    });
  });
});
