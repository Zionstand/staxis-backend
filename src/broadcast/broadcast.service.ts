import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { CreateBroadcastDto } from './dto/create-broadcast.dto';
import { AttachmentDto } from './dto/create-broadcast.dto';

@Injectable()
export class BroadcastService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  /** Return all non-deleted CLIENT users for recipient selection. */
  async getRecipients(search?: string) {
    const users = await this.prisma.user.findMany({
      where: {
        isDeleted: false,
        role: 'CLIENT',
        ...(search
          ? {
              OR: [
                { firstName: { contains: search, mode: 'insensitive' } },
                { lastName: { contains: search, mode: 'insensitive' } },
                { email: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        company: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return { users };
  }

  /** Send a broadcast email and persist the record. */
  async sendBroadcast(dto: CreateBroadcastDto, adminId?: string) {
    const users = await this.prisma.user.findMany({
      where: { id: { in: dto.recipientIds }, isDeleted: false },
      select: { id: true, firstName: true, lastName: true, email: true },
    });

    if (users.length === 0) {
      throw new NotFoundException('No valid recipients found');
    }

    const { sent, failed } = await this.mail.sendBulkMail({
      recipients: users.map((u) => ({
        email: u.email,
        name: `${u.firstName} ${u.lastName}`,
      })),
      subject: dto.subject,
      html: dto.content,
      attachments: dto.attachments,
    });

    const broadcast = await this.prisma.broadcast.create({
      data: {
        subject: dto.subject,
        content: dto.content,
        recipientCount: users.length,
        ...(adminId ? { sentById: adminId } : {}),
      },
    });

    return {
      broadcast,
      sent,
      failed,
      message: `Broadcast sent to ${sent} recipient${sent !== 1 ? 's' : ''}${failed > 0 ? `, ${failed} failed` : ''}`,
    };
  }

  /** List all broadcasts, newest first. */
  async getBroadcasts() {
    const broadcasts = await this.prisma.broadcast.findMany({
      orderBy: { sentAt: 'desc' },
      include: {
        sentBy: {
          select: { firstName: true, lastName: true, email: true },
        },
      },
    });
    return { broadcasts };
  }

  /** Get a single broadcast by ID. */
  async getBroadcastDetail(id: string) {
    const broadcast = await this.prisma.broadcast.findUnique({
      where: { id },
      include: {
        sentBy: {
          select: { firstName: true, lastName: true, email: true },
        },
      },
    });
    if (!broadcast) throw new NotFoundException('Broadcast not found');
    return { broadcast };
  }
}
