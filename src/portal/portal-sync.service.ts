import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { notDeleted } from 'src/utils/prismaFilters';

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
  plans: {
    id: string;
    name: string;
    price: number;
    responseTime: string;
    track: string;
  }[];
  contacts: { email: string; name: string }[];
}

// What the portal may read about a company: who they are, which plans they chose and where the
// subscription stands. No passwords, tokens, payment references or ticket content.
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
      plans: c.selectedPlans.flatMap((id) => {
        const p = byId.get(id);
        return p
          ? [
              {
                id: p.id,
                name: p.name,
                price: p.price,
                responseTime: p.responseTime,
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
}
