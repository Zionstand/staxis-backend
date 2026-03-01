import { Injectable, Logger } from '@nestjs/common';
import Mailjet from 'node-mailjet';

const SENDER_NAME = 'Staxis by ZDT';

@Injectable()
export class MailService {
  private readonly mailjet: ReturnType<typeof Mailjet.apiConnect>;
  private readonly logger = new Logger(MailService.name);

  constructor() {
    this.mailjet = Mailjet.apiConnect(
      process.env.MAILJET_API_PUBLIC_KEY!,
      process.env.MAILJET_API_PRIVATE_KEY!,
    );
  }

  /** Send an email to a single recipient. */
  async sendMail({
    toEmail,
    toName,
    subject,
    html,
  }: {
    toEmail: string;
    toName: string;
    subject: string;
    html: string;
  }): Promise<void> {
    try {
      await this.mailjet.post('send', { version: 'v3.1' }).request({
        Messages: [
          {
            From: {
              Email: process.env.SENDER_EMAIL_ADDRESS,
              Name: SENDER_NAME,
            },
            To: [{ Email: toEmail, Name: toName }],
            Subject: subject,
            HTMLPart: html,
          },
        ],
      });
    } catch (err) {
      this.logger.error(`Failed to send email to ${toEmail}: ${err}`);
    }
  }

  /** Send an email to the admin (reads ADMIN_EMAIL_ADDRESS from env). */
  async sendAdminMail({
    subject,
    html,
  }: {
    subject: string;
    html: string;
  }): Promise<void> {
    const adminEmail = process.env.ADMIN_EMAIL_ADDRESS;
    if (!adminEmail) {
      this.logger.warn('ADMIN_EMAIL_ADDRESS not set — skipping admin email');
      return;
    }
    await this.sendMail({
      toEmail: adminEmail,
      toName: 'Staxis Admin',
      subject,
      html,
    });
  }
}
