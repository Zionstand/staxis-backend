import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { notDeleted } from 'src/utils/prismaFilters';

// A plan as the portal sees it. trackId and order let the portal find the next tier up;
// features and forLabel are the text Staxis itself shows, so the two never disagree.
export interface SyncPlan {
  id: string;
  name: string;
  price: number;
  setupFee: number | null;
  responseTime: string;
  forLabel: string;
  features: string[];
  isCustom: boolean;
  order: number;
  trackId: string;
  track: string;
}

export interface SyncCompany {
  id: string;
  name: string;
  status: string;
  paymentVerified: boolean;
  subscriptionType: string;
  amount: number;
  nextBilling: Date | null;
  trialEndsAt: Date | null;
  gracePeriodEndsAt: Date | null;
  websiteUrl: string | null;
  plans: SyncPlan[];
  contacts: { email: string; name: string }[];
}

// What the portal may read about a company: who they are, which plans they chose and where the
// subscription stands. No passwords, tokens, payment references or ticket content.
// A Staxis admin as the portal's Team page sees them: enough to offer an invitation, nothing
// that signs anyone in.
export interface SyncStaff {
  id: string;
  email: string;
  name: string;
  position: string;
}

@Injectable()
export class PortalSyncService {
  constructor(private prisma: PrismaService) {}

  private async shape(
    companies: {
      id: string;
      name: string;
      status: string;
      paymentVerified: boolean;
      subscriptionType: string;
      amount: number;
      nextBilling: Date | null;
      trialEndsAt: Date | null;
      gracePeriodEndsAt: Date | null;
      websiteUrl: string | null;
      selectedPlans: string[];
      users: { email: string; firstName: string; lastName: string }[];
    }[],
  ): Promise<SyncCompany[]> {
    const planIds = [...new Set(companies.flatMap((c) => c.selectedPlans))];
    const plans = planIds.length
      ? await this.prisma.plan.findMany({
          where: { id: { in: planIds } },
          select: {
            id: true,
            name: true,
            price: true,
            responseTime: true,
            setupFee: true,
            forLabel: true,
            features: true,
            isCustom: true,
            order: true,
            trackId: true,
            track: { select: { label: true, title: true } },
          },
        })
      : [];
    const byId = new Map(plans.map((p) => [p.id, p]));

    return companies.map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      paymentVerified: c.paymentVerified,
      subscriptionType: c.subscriptionType,
      amount: c.amount,
      nextBilling: c.nextBilling,
      trialEndsAt: c.trialEndsAt,
      gracePeriodEndsAt: c.gracePeriodEndsAt,
      websiteUrl: c.websiteUrl,
      plans: c.selectedPlans.flatMap((id) => {
        const p = byId.get(id);
        return p
          ? [
              {
                id: p.id,
                name: p.name,
                price: p.price,
                setupFee: p.setupFee,
                responseTime: p.responseTime,
                forLabel: p.forLabel,
                features: p.features,
                isCustom: p.isCustom,
                order: p.order,
                trackId: p.trackId,
                track: p.track.title,
              },
            ]
          : [];
      }),
      contacts: c.users.map((u) => ({
        email: u.email,
        name: `${u.firstName} ${u.lastName}`.trim(),
      })),
    }));
  }

  private readonly select = {
    id: true,
    name: true,
    status: true,
    paymentVerified: true,
    subscriptionType: true,
    amount: true,
    nextBilling: true,
    trialEndsAt: true,
    gracePeriodEndsAt: true,
    websiteUrl: true,
    selectedPlans: true,
    users: {
      where: { ...notDeleted(), role: 'CLIENT' as const },
      select: { email: true, firstName: true, lastName: true },
      take: 5,
    },
  };

  // Matches the company name, or the email of anyone who belongs to it.
  async search(q: string): Promise<{ companies: SyncCompany[] }> {
    const term = q.trim();
    const rows = await this.prisma.company.findMany({
      where: term
        ? {
            OR: [
              { name: { contains: term, mode: 'insensitive' } },
              {
                users: {
                  some: {
                    email: { contains: term, mode: 'insensitive' },
                    ...notDeleted(),
                  },
                },
              },
            ],
          }
        : {},
      orderBy: { updatedAt: 'desc' },
      take: 20,
      select: this.select,
    });
    return { companies: await this.shape(rows) };
  }

  async one(id: string): Promise<{ company: SyncCompany }> {
    const row = await this.prisma.company.findUnique({
      where: { id },
      select: this.select,
    });
    if (!row) throw new NotFoundException('Company not found');
    const [company] = await this.shape([row]);
    return { company };
  }

  // Verified companies whose first paid transaction falls in the last `days` days. The portal's
  // catch-up uses it for first-payment notices that never arrived. Ids only.
  async firstPaid(days: number): Promise<{ ids: string[] }> {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const rows = await this.prisma.transaction.groupBy({
      by: ['companyId'],
      where: { status: 'Paid', company: { paymentVerified: true } },
      _min: { date: true },
      having: { date: { _min: { gte: since } } },
      take: 500,
      orderBy: { companyId: 'asc' },
    });
    return { ids: rows.map((r) => r.companyId) };
  }

  // The people who hold an admin position here, so the portal can offer to invite them. No
  // passwords or tokens, and nobody who has been deleted.
  async staff(): Promise<{ staff: SyncStaff[] }> {
    const rows = await this.prisma.admin.findMany({
      where: { user: { ...notDeleted() } },
      orderBy: { createdAt: 'asc' },
      take: 200,
      select: {
        id: true,
        position: true,
        user: { select: { email: true, firstName: true, lastName: true } },
      },
    });
    return {
      staff: rows.map((a) => ({
        id: a.id,
        email: a.user.email.toLowerCase(),
        name: `${a.user.firstName} ${a.user.lastName}`.trim(),
        position: a.position,
      })),
    };
  }

  // Every plan a client could be offered: active plans, grouped by track in display order.
  async plans(): Promise<{
    tracks: { id: string; title: string; label: string; plans: SyncPlan[] }[];
  }> {
    const tracks = await this.prisma.track.findMany({
      orderBy: { order: 'asc' },
      select: {
        id: true,
        title: true,
        label: true,
        plans: {
          where: { isActive: true },
          orderBy: { order: 'asc' },
          select: {
            id: true,
            name: true,
            price: true,
            setupFee: true,
            responseTime: true,
            forLabel: true,
            features: true,
            isCustom: true,
            order: true,
            trackId: true,
          },
        },
      },
    });
    return {
      tracks: tracks.map((t) => ({
        id: t.id,
        title: t.title,
        label: t.label,
        plans: t.plans.map((p) => ({ ...p, track: t.title })),
      })),
    };
  }
}
