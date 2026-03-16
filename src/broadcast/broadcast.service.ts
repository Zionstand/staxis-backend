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

  /** Return all tracks from the database. */
  async getTracks() {
    const tracks = await this.prisma.track.findMany({
      orderBy: { order: 'asc' },
      select: { id: true, label: true, title: true, color: true },
    });
    return { tracks };
  }

  /**
   * Return CLIENT users for recipient selection.
   * When trackIds are provided, returns only users whose company has a
   * verified subscription in at least one of those tracks (union).
   * When trackIds is empty/absent, returns all non-deleted CLIENT users.
   */
  async getRecipients(search?: string, trackIds?: string[]) {
    // Build the company filter when specific tracks are requested
    let companyIdFilter: { in: string[] } | undefined;

    if (trackIds?.length) {
      // 1. Find all plan IDs belonging to the requested tracks
      const plans = await this.prisma.plan.findMany({
        where: { trackId: { in: trackIds } },
        select: { id: true },
      });
      const planIds = plans.map((p) => p.id);

      // 2. Find companies that have ≥1 of those plans AND have paid
      const companies = await this.prisma.company.findMany({
        where: {
          selectedPlans: { hasSome: planIds },
          paymentVerified: true,
        },
        select: { id: true },
      });
      companyIdFilter = { in: companies.map((c) => c.id) };
    }

    const users = await this.prisma.user.findMany({
      where: {
        isDeleted: false,
        role: 'CLIENT',
        ...(companyIdFilter ? { companyId: companyIdFilter } : {}),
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
        company: {
          select: { name: true, selectedPlans: true, paymentVerified: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Attach which tracks each user belongs to (for display in the frontend)
    const allPlans = await this.prisma.plan.findMany({
      select: {
        id: true,
        track: { select: { id: true, label: true, color: true } },
      },
    });
    const planTrackMap = new Map(allPlans.map((p) => [p.id, p.track]));

    const enriched = users.map((u) => {
      const subscribedTrackMap = new Map<
        string,
        { id: string; label: string; color: string }
      >();
      if (u.company?.paymentVerified) {
        for (const planId of u.company.selectedPlans) {
          const track = planTrackMap.get(planId);
          if (track) subscribedTrackMap.set(track.id, track);
        }
      }
      return {
        id: u.id,
        firstName: u.firstName,
        lastName: u.lastName,
        email: u.email,
        company: u.company ? { name: u.company.name } : null,
        tracks: Array.from(subscribedTrackMap.values()),
      };
    });

    return { users: enriched };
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
        targetTrackIds: dto.targetTrackIds ?? [],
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

  /** List all non-deleted broadcasts, newest first. */
  async getBroadcasts() {
    const broadcasts = await this.prisma.broadcast.findMany({
      where: { deletedAt: null },
      orderBy: { sentAt: 'desc' },
      include: {
        sentBy: {
          select: { firstName: true, lastName: true, email: true },
        },
      },
    });

    // Enrich each broadcast with track details for its targetTrackIds
    const allTracks = await this.prisma.track.findMany({
      select: { id: true, label: true, color: true },
    });
    const trackMap = new Map(allTracks.map((t) => [t.id, t]));

    const enriched = broadcasts.map((b) => ({
      ...b,
      targetTracks: b.targetTrackIds
        .map((id) => trackMap.get(id))
        .filter(Boolean),
    }));

    return { broadcasts: enriched };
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
    if (!broadcast || broadcast.deletedAt)
      throw new NotFoundException('Broadcast not found');
    return { broadcast };
  }

  /** Soft-delete a broadcast by setting deletedAt. */
  async deleteBroadcast(id: string) {
    const broadcast = await this.prisma.broadcast.findUnique({ where: { id } });
    if (!broadcast || broadcast.deletedAt)
      throw new NotFoundException('Broadcast not found');
    await this.prisma.broadcast.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    return { message: 'Broadcast deleted' };
  }
}
