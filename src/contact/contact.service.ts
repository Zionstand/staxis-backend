import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { NOTIFICATION_EVENTS } from 'src/notification/events/notification.events';
import {
  NotificationType,
  RecipientType,
} from 'src/notification/enums/notification-type.enum';
import { ContactStatus } from 'generated/prisma/enums';
import { ContactAcknowledgementEmail } from 'emails/contact-acknowledgement-email';
import { AdminContactNotificationEmail } from 'emails/admin-contact-notification-email';
import { CreateContactDto } from './dto/create-contact.dto';
import { UpdateContactStatusDto } from './dto/update-contact.dto';

@Injectable()
export class ContactService {
  private readonly logger = new Logger(ContactService.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private events: EventEmitter2,
  ) {}

  // ─── Public: submit ──────────────────────────────────────────────────────────

  /**
   * Handle a public contact-form submission: gate on Turnstile, persist the
   * message, then fan out notifications (sender ack, admin email, admin bell)
   * without blocking the response — a slow mail send must never fail the submit
   * or make the visitor resend.
   */
  async submit(dto: CreateContactDto) {
    await this.verifyTurnstile(dto.turnstileToken);

    const message = await this.prisma.contactMessage.create({
      data: {
        name: dto.name.trim(),
        email: dto.email.trim().toLowerCase(),
        company: dto.company?.trim() || null,
        message: dto.message.trim(),
      },
    });

    // Fire-and-forget: the row is saved, so notifications are best-effort.
    this.notify(message).catch((err) =>
      this.logger.error(
        `Contact notifications failed for ${message.id}: ${String(err)}`,
      ),
    );

    return { id: message.id, received: true };
  }

  private async notify(message: {
    id: string;
    name: string;
    email: string;
    company: string | null;
    message: string;
  }) {
    const firstName = message.name.split(/\s+/)[0] || 'there';

    // 1. Acknowledge the sender.
    await this.mail.sendMail({
      toEmail: message.email,
      toName: message.name,
      subject: "We've received your message — Staxis",
      html: ContactAcknowledgementEmail({
        firstName,
        message: message.message,
      }),
    });

    // 2. Email every admin (reliable primary channel), and 3. drop an in-app
    //    notification into each admin's bell so it surfaces in the dashboard.
    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN', isDeleted: false },
      select: { id: true, email: true, firstName: true, lastName: true },
    });

    const html = AdminContactNotificationEmail({
      name: message.name,
      email: message.email,
      company: message.company,
      message: message.message,
      messageId: message.id,
    });

    for (const admin of admins) {
      await this.mail.sendMail({
        toEmail: admin.email,
        toName: `${admin.firstName} ${admin.lastName}`,
        subject: `New contact message from ${message.name}`,
        html,
      });

      // Per-admin so it matches the notification query (which filters by userId).
      this.events.emit(NOTIFICATION_EVENTS.EMIT, {
        type: NotificationType.CONTACT_MESSAGE_RECEIVED,
        title: 'New contact message',
        message: `${message.name} sent a message through the contact form.`,
        userId: admin.id,
        recipientType: RecipientType.ADMIN,
        metadata: { contactMessageId: message.id },
      });
    }
  }

  // ─── Admin: inbox ────────────────────────────────────────────────────────────

  list(status?: ContactStatus) {
    return this.prisma.contactMessage.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
    });
  }

  async get(id: string) {
    const message = await this.prisma.contactMessage.findUnique({
      where: { id },
    });
    if (!message) throw new NotFoundException('Message not found');
    // Opening a NEW message marks it read — the natural moment for it.
    if (message.status === ContactStatus.NEW) {
      return this.prisma.contactMessage.update({
        where: { id },
        data: { status: ContactStatus.READ },
      });
    }
    return message;
  }

  async updateStatus(id: string, dto: UpdateContactStatusDto, adminId: string) {
    const exists = await this.prisma.contactMessage.findUnique({
      where: { id },
    });
    if (!exists) throw new NotFoundException('Message not found');
    return this.prisma.contactMessage.update({
      where: { id },
      data: {
        status: dto.status,
        adminNote: dto.adminNote ?? exists.adminNote,
        handledById: adminId,
      },
    });
  }

  async unreadCount() {
    return {
      count: await this.prisma.contactMessage.count({
        where: { status: ContactStatus.NEW },
      }),
    };
  }

  // ─── Turnstile ───────────────────────────────────────────────────────────────

  /**
   * Verify a Cloudflare Turnstile token. Kept local rather than importing
   * AuthService (which isn't exported and carries heavy deps) — it's the same
   * siteverify call used on the auth routes.
   */
  private async verifyTurnstile(token: string | undefined) {
    // No secret configured (e.g. local dev) → don't hard-block submissions.
    if (!process.env.TURNSTILE_SECRET_KEY) {
      this.logger.warn('TURNSTILE_SECRET_KEY not set — skipping CAPTCHA check');
      return;
    }
    if (!token) throw new BadRequestException('CAPTCHA is required.');

    try {
      const res = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            secret: process.env.TURNSTILE_SECRET_KEY,
            response: token,
          }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!res.ok) {
        this.logger.error(`Turnstile verify returned HTTP ${res.status}`);
        throw new BadRequestException(
          'CAPTCHA verification failed. Please try again.',
        );
      }
      const data = (await res.json()) as { success?: boolean };
      if (!data?.success) {
        throw new UnauthorizedException('CAPTCHA verification failed.');
      }
    } catch (err) {
      if (
        err instanceof UnauthorizedException ||
        err instanceof BadRequestException
      ) {
        throw err;
      }
      this.logger.error(`Turnstile verify errored: ${String(err)}`);
      throw new BadRequestException(
        'CAPTCHA verification failed. Please try again.',
      );
    }
  }
}
