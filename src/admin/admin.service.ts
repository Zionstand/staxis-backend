import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AdminPosition } from 'generated/prisma/enums';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { CreateAdminDto } from './dto/create-admin.dto';
import slugify from 'slugify';
import * as bcrypt from 'bcryptjs';
import { publicTransaction } from 'src/payment/payment-snapshot.util';

@Injectable()
export class AdminService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  async createAdmin(createAdminDto: CreateAdminDto) {
    const existing = await this.prisma.user.findUnique({
      where: { email: createAdminDto.email },
    });
    if (existing) throw new ConflictException('Email already in use');

    const hashedPassword = await bcrypt.hash(createAdminDto.password, 10);

    const baseUsername = slugify(
      `${createAdminDto.firstName} ${createAdminDto.lastName}`,
      { lower: true },
    );
    let username = baseUsername;
    let counter = 1;
    while (await this.prisma.user.findUnique({ where: { username } })) {
      username = `${baseUsername}-${counter}`;
      counter++;
    }

    const user = await this.prisma.$transaction(async (tx) => {
      const newUser = await tx.user.create({
        data: {
          firstName: createAdminDto.firstName,
          lastName: createAdminDto.lastName,
          email: createAdminDto.email,
          password: hashedPassword,
          phoneNumber: createAdminDto.phoneNumber,
          username,
          role: 'ADMIN',
        },
      });

      await tx.admin.create({
        data: {
          userId: newUser.id,
          position: createAdminDto.position ?? AdminPosition.ADMIN,
        },
      });

      return newUser;
    });

    return {
      message: 'Admin account created successfully',
      admin: {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        role: user.role,
        position: createAdminDto.position ?? AdminPosition.ADMIN,
      },
    };
  }

  async getSubscribers(search?: string) {
    const companies = await this.prisma.company.findMany({
      where: search
        ? { name: { contains: search, mode: 'insensitive' } }
        : undefined,
      include: {
        users: {
          select: { id: true, firstName: true, lastName: true, email: true },
          take: 1,
        },
        transactions: { orderBy: { date: 'desc' }, take: 1 },
      },
      orderBy: { createdAt: 'desc' },
    });

    const allPlanIds = [...new Set(companies.flatMap((c) => c.selectedPlans))];
    const planMap: Record<string, string> = {};
    if (allPlanIds.length > 0) {
      const plans = await this.prisma.plan.findMany({
        where: { id: { in: allPlanIds } },
        select: { id: true, name: true },
      });
      for (const p of plans) planMap[p.id] = p.name;
    }

    const result = companies.map((c) => ({
      ...c,
      transactions: c.transactions.map((transaction) =>
        publicTransaction(transaction),
      ),
      selectedPlans: c.selectedPlans.map((id) => planMap[id] ?? id),
    }));

    return { companies: result };
  }

  async getStats() {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const twoDaysAgo = new Date(now.getTime() - 48 * 60 * 60 * 1000);
    const startOfWeek = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const startOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    );
    const twelveMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 11, 1);

    const [
      revenueAgg,
      openTickets,
      urgentOpenTickets,
      recentTransactions,
      allTransactionsSince12Months,
      allCompanies,
      ticketsByPriority,
      ticketsByCategory,
      resolvedTickets,
      overdueTickets,
      auditToday,
      auditThisWeek,
      auditByFollowUp,
      recentAuditNew,
      openTicketsByCompany,
      managerRecords,
      recentSignups,
    ] = await Promise.all([
      // All-time revenue
      this.prisma.transaction.aggregate({
        where: { status: 'Paid' },
        _sum: { amount: true },
      }),

      // Open tickets count
      this.prisma.ticket.count({ where: { status: 'OPEN' } }),

      // Urgent open tickets
      this.prisma.ticket.count({
        where: { status: 'OPEN', priority: 'URGENT' },
      }),

      // Recent transactions for activity feed
      this.prisma.transaction.findMany({
        where: { status: { in: ['Paid', 'Pending'] } },
        orderBy: { date: 'desc' },
        take: 8,
        include: { company: { select: { name: true } } },
      }),

      // Transactions in last 12 months for monthly chart
      this.prisma.transaction.findMany({
        where: { date: { gte: twelveMonthsAgo }, status: 'Paid' },
        select: { amount: true, date: true },
        orderBy: { date: 'asc' },
      }),

      // All companies (for plan adoption, status breakdown, trial conversion, MRR)
      this.prisma.company.findMany({
        select: {
          selectedPlans: true,
          status: true,
          isTrialUsed: true,
          paymentVerified: true,
          createdAt: true,
          amount: true,
        },
      }),

      // Active+in-progress tickets by priority
      this.prisma.ticket.groupBy({
        by: ['priority'],
        where: { status: { in: ['OPEN', 'IN_PROGRESS'] } },
        _count: { id: true },
      }),

      // Active+in-progress tickets by category
      this.prisma.ticket.groupBy({
        by: ['category'],
        where: { status: { in: ['OPEN', 'IN_PROGRESS'] } },
        _count: { id: true },
      }),

      // Resolved tickets for avg resolution time
      this.prisma.ticket.findMany({
        where: {
          status: { in: ['RESOLVED', 'CLOSED'] },
          resolvedAt: { not: null },
        },
        select: { createdAt: true, resolvedAt: true },
        take: 100,
        orderBy: { resolvedAt: 'desc' },
      }),

      // Overdue: OPEN/IN_PROGRESS older than 48h
      this.prisma.ticket.findMany({
        where: {
          status: { in: ['OPEN', 'IN_PROGRESS'] },
          createdAt: { lte: twoDaysAgo },
        },
        select: {
          id: true,
          subject: true,
          priority: true,
          company: { select: { name: true } },
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
        take: 5,
      }),

      // Audit leads today
      this.prisma.auditSubmission.count({
        where: { createdAt: { gte: startOfToday } },
      }),

      // Audit leads this week
      this.prisma.auditSubmission.count({
        where: { createdAt: { gte: startOfWeek } },
      }),

      // Audit follow-up funnel
      this.prisma.auditSubmission.groupBy({
        by: ['followUpStatus'],
        _count: { id: true },
      }),

      // Recent NEW audit leads (not followed up)
      this.prisma.auditSubmission.findMany({
        where: { followUpStatus: 'NEW' },
        select: {
          id: true,
          name: true,
          company: true,
          email: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),

      // Open+in-progress tickets grouped by company (for manager workload)
      this.prisma.ticket.groupBy({
        by: ['companyId'],
        where: { status: { in: ['OPEN', 'IN_PROGRESS'] } },
        _count: { id: true },
      }),

      // IT manager assignments
      this.prisma.companyManager.findMany({
        include: {
          admin: {
            include: {
              user: {
                select: { firstName: true, lastName: true, image: true },
              },
            },
          },
        },
      }),

      // Recent company signups for activity feed
      this.prisma.company.findMany({
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, name: true, createdAt: true },
      }),
    ]);

    // ─── KPI computations ────────────────────────────────────────────────────

    const activeSubscribers = allCompanies.filter(
      (c) => c.status === 'ACTIVE' && c.paymentVerified,
    ).length;
    const trialSubscribers = allCompanies.filter(
      (c) => c.status === 'TRIAL',
    ).length;
    const pastDueAccounts = allCompanies.filter(
      (c) => c.status === 'PAST_DUE',
    ).length;
    const cancelledCount = allCompanies.filter(
      (c) => c.status === 'CANCELLED',
    ).length;
    const newSubscribersThisMonth = allCompanies.filter(
      (c) => new Date(c.createdAt) >= startOfMonth,
    ).length;

    const totalRevenue = revenueAgg._sum.amount ?? 0;

    // MRR = sum of active paying companies' monthly amounts
    const mrr = allCompanies
      .filter((c) => c.status === 'ACTIVE' && c.paymentVerified)
      .reduce((sum, c) => sum + (c.amount ?? 0), 0);
    const arpu =
      activeSubscribers > 0 ? Math.round(mrr / activeSubscribers) : 0;

    // ─── Status breakdown ────────────────────────────────────────────────────

    const statusBreakdown = {
      ACTIVE: activeSubscribers,
      TRIAL: trialSubscribers,
      PAST_DUE: pastDueAccounts,
      CANCELLED: cancelledCount,
      total: allCompanies.length,
    };

    // ─── Monthly revenue (last 12 months) ────────────────────────────────────

    const monthlyRevenue = this.computeMonthlyRevenue(
      allTransactionsSince12Months,
      now,
    );

    // ─── Plan adoption ───────────────────────────────────────────────────────

    const planCounts: Record<string, number> = {};
    let bundleSubscribers = 0;
    let soloSubscribers = 0;
    for (const c of allCompanies) {
      if (c.selectedPlans.length > 1) bundleSubscribers++;
      else if (c.selectedPlans.length === 1) soloSubscribers++;
      for (const planId of c.selectedPlans) {
        planCounts[planId] = (planCounts[planId] ?? 0) + 1;
      }
    }

    const planIds = Object.keys(planCounts);
    const plans =
      planIds.length > 0
        ? await this.prisma.plan.findMany({
            where: { id: { in: planIds } },
            select: {
              id: true,
              name: true,
              track: { select: { label: true, color: true } },
            },
          })
        : [];
    const planMap = Object.fromEntries(plans.map((p) => [p.id, p]));
    const planAdoption = Object.entries(planCounts)
      .map(([planId, count]) => ({
        planId,
        count,
        name: planMap[planId]?.name ?? 'Unknown',
        trackLabel: planMap[planId]?.track?.label ?? '',
        trackColor: planMap[planId]?.track?.color ?? '#888',
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    // ─── Trial conversion ────────────────────────────────────────────────────

    const trialUsed = allCompanies.filter((c) => c.isTrialUsed);
    const trialConverted = trialUsed.filter(
      (c) => c.status === 'ACTIVE' && c.paymentVerified,
    );
    const trialConversion = {
      totalTrials: trialUsed.length,
      converted: trialConverted.length,
      conversionRate:
        trialUsed.length > 0
          ? Math.round((trialConverted.length / trialUsed.length) * 100)
          : 0,
    };

    // ─── Ticket intelligence ─────────────────────────────────────────────────

    const avgResolutionHours =
      resolvedTickets.length > 0
        ? Math.round(
            resolvedTickets.reduce((sum, t) => {
              if (!t.resolvedAt) return sum;
              const diff =
                new Date(t.resolvedAt).getTime() -
                new Date(t.createdAt).getTime();
              return sum + diff / (1000 * 60 * 60);
            }, 0) / resolvedTickets.length,
          )
        : 0;

    // ─── IT Manager workload ─────────────────────────────────────────────────

    const ticketByCompanyMap = Object.fromEntries(
      openTicketsByCompany.map((t) => [t.companyId, t._count.id]),
    );

    const adminMap: Record<
      string,
      {
        adminId: string;
        firstName: string;
        lastName: string;
        image: string | null;
        position: string;
        companyIds: string[];
      }
    > = {};
    for (const cm of managerRecords) {
      if (!adminMap[cm.adminId]) {
        adminMap[cm.adminId] = {
          adminId: cm.adminId,
          firstName: cm.admin.user.firstName,
          lastName: cm.admin.user.lastName,
          image: cm.admin.user.image,
          position: cm.admin.position,
          companyIds: [],
        };
      }
      adminMap[cm.adminId].companyIds.push(cm.companyId);
    }
    const managerWorkload = Object.values(adminMap).map((a) => ({
      adminId: a.adminId,
      firstName: a.firstName,
      lastName: a.lastName,
      image: a.image,
      position: a.position,
      companyCount: a.companyIds.length,
      openTickets: a.companyIds.reduce(
        (sum, cid) => sum + (ticketByCompanyMap[cid] ?? 0),
        0,
      ),
    }));

    // ─── Unified activity feed ────────────────────────────────────────────────

    const activityFeed = [
      ...recentTransactions.slice(0, 5).map((tx) => ({
        type: 'payment' as const,
        label: `Payment ${tx.status === 'Paid' ? 'received' : 'pending'} — ₦${tx.amount.toLocaleString()}`,
        sub: tx.company.name,
        date: tx.date as unknown as string,
        color: tx.status === 'Paid' ? 'emerald' : 'amber',
      })),
      ...recentSignups.slice(0, 5).map((c) => ({
        type: 'signup' as const,
        label: 'New subscriber joined',
        sub: c.name,
        date: c.createdAt as unknown as string,
        color: 'blue',
      })),
    ]
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, 10);

    return {
      // Core KPIs
      totalRevenue,
      mrr,
      activeSubscribers,
      trialSubscribers,
      pastDueAccounts,
      cancelledCount,
      newSubscribersThisMonth,
      openTickets,
      urgentOpenTickets,
      arpu,

      // Charts
      monthlyRevenue,
      statusBreakdown,
      planAdoption,
      bundleVsSolo: { bundle: bundleSubscribers, solo: soloSubscribers },

      // Trial conversion
      trialConversion,

      // Ticket intelligence
      ticketsByPriority: ticketsByPriority.map((t) => ({
        priority: t.priority,
        count: t._count.id,
      })),
      ticketsByCategory: ticketsByCategory.map((t) => ({
        category: t.category,
        count: t._count.id,
      })),
      avgResolutionHours,
      overdueTickets,

      // Audit leads
      auditToday,
      auditThisWeek,
      auditFunnel: auditByFollowUp.map((a) => ({
        status: a.followUpStatus,
        count: a._count.id,
      })),
      recentAuditNew,

      // Activity
      recentTransactions: recentTransactions.map((transaction) => ({
        ...publicTransaction(transaction),
        company: transaction.company,
      })),
      activityFeed,

      // Manager workload
      managerWorkload,
    };
  }

  private computeMonthlyRevenue(
    transactions: { amount: number; date: Date }[],
    now: Date,
  ): Array<{ month: string; revenue: number; label: string }> {
    const months: Array<{ month: string; revenue: number; label: string }> = [];

    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleDateString('en-US', {
        month: 'short',
        year: '2-digit',
      });
      months.push({ month: key, revenue: 0, label });
    }

    for (const tx of transactions) {
      const d = new Date(tx.date);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const bucket = months.find((m) => m.month === key);
      if (bucket) bucket.revenue += tx.amount;
    }

    return months;
  }

  async getSubscriberDetail(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: {
        users: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phoneNumber: true,
            createdAt: true,
            onboardingCompleted: true,
          },
        },
        transactions: { orderBy: { date: 'desc' } },
        tickets: { orderBy: { createdAt: 'desc' } },
      },
    });

    if (!company) throw new NotFoundException('Subscriber not found');

    let plans: any[] = [];
    if (company.selectedPlans.length > 0) {
      plans = await this.prisma.plan.findMany({
        where: { id: { in: company.selectedPlans } },
        select: {
          id: true,
          name: true,
          price: true,
          forLabel: true,
          features: true,
          responseTime: true,
          track: { select: { title: true, label: true, color: true } },
        },
      });
    }

    return {
      company: {
        id: company.id,
        name: company.name,
        companyID: company.companyID,
        slug: company.slug,
        websiteUrl: company.websiteUrl,
        industry: company.industry,
        companySize: company.companySize,
        companyPhone: company.companyPhone,
        logoUrl: company.logoUrl,
        address: company.address,
        city: company.city,
        state: company.state,
        country: company.country,
        rcNumber: company.rcNumber,
        status: company.status,
        amount: company.amount,
        bundleDiscount: company.bundleDiscount,
        subscriptionType: company.subscriptionType,
        nextBilling: company.nextBilling,
        paymentVerified: company.paymentVerified,
        paystackCustomerCode: company.paystackCustomerCode,
        paystackSubCode: company.paystackSubCode,
        createdAt: company.createdAt,
      },
      users: company.users,
      plans,
      transactions: company.transactions.map((transaction) =>
        publicTransaction(transaction),
      ),
      tickets: company.tickets,
    };
  }

  async updateSubscriptionStatus(
    companyId: string,
    status: 'ACTIVE' | 'PAST_DUE' | 'CANCELLED',
  ) {
    const updated = await this.prisma.company.update({
      where: { id: companyId },
      data: { status },
    });
    return {
      company: updated,
      message: `Subscription ${status.toLowerCase()}`,
    };
  }

  // ─── Admin Team ────────────────────────────────────────────────────────────

  async getAdminTeam() {
    const admins = await this.prisma.admin.findMany({
      where: { user: { isDeleted: false } },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phoneNumber: true,
            image: true,
          },
        },
        managedCompanies: {
          select: {
            companyId: true,
            company: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return {
      admins: admins.map((a) => ({
        id: a.id,
        userId: a.userId,
        position: a.position,
        firstName: a.user.firstName,
        lastName: a.user.lastName,
        email: a.user.email,
        phoneNumber: a.user.phoneNumber,
        image: a.user.image,
        managedCompanies: a.managedCompanies.map((m) => m.company),
      })),
    };
  }

  // ─── IT Manager Assignment ─────────────────────────────────────────────────

  private async requireSuperAdmin(userId: string) {
    const admin = await this.prisma.admin.findFirst({ where: { userId } });
    if (!admin || admin.position !== AdminPosition.SUPER_ADMIN) {
      throw new ForbiddenException('Only Super Admins can manage IT Managers');
    }
    return admin;
  }

  async getCompanyManagers(companyId: string) {
    const managers = await this.prisma.companyManager.findMany({
      where: { companyId },
      include: {
        admin: {
          include: {
            user: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                phoneNumber: true,
                image: true,
              },
            },
          },
        },
        assignedBy: { select: { firstName: true, lastName: true } },
      },
      orderBy: { assignedAt: 'asc' },
    });

    return {
      managers: managers.map((m) => ({
        id: m.id,
        adminId: m.adminId,
        assignedAt: m.assignedAt,
        assignedBy: `${m.assignedBy.firstName} ${m.assignedBy.lastName}`,
        position: m.admin.position,
        firstName: m.admin.user.firstName,
        lastName: m.admin.user.lastName,
        email: m.admin.user.email,
        phoneNumber: m.admin.user.phoneNumber,
        image: m.admin.user.image,
      })),
    };
  }

  async assignManager(
    companyId: string,
    adminId: string,
    assignedByUserId: string,
  ) {
    await this.requireSuperAdmin(assignedByUserId);

    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: {
        users: { select: { email: true, firstName: true }, take: 1 },
      },
    });
    if (!company) throw new NotFoundException('Company not found');

    const admin = await this.prisma.admin.findUnique({
      where: { id: adminId },
      include: {
        user: { select: { firstName: true, lastName: true, email: true } },
      },
    });
    if (!admin) throw new NotFoundException('Admin not found');

    const existing = await this.prisma.companyManager.findUnique({
      where: { companyId_adminId: { companyId, adminId } },
    });
    if (existing)
      throw new ConflictException(
        'Already assigned as IT Manager for this company',
      );

    const assignment = await this.prisma.companyManager.create({
      data: { companyId, adminId, assignedById: assignedByUserId },
    });

    this.mail
      .sendMail({
        toEmail: admin.user.email,
        toName: admin.user.firstName,
        subject: `You've been assigned as IT Manager — ${company.name}`,
        html: `
          <p>Hi ${admin.user.firstName},</p>
          <p>You have been assigned as the <strong>IT Manager</strong> for <strong>${company.name}</strong>.</p>
          <p>You can view and manage their tickets from your admin panel.</p>
          <p>— Staxis Team</p>
        `,
      })
      .catch(() => {});

    if (company.users[0]) {
      this.mail
        .sendMail({
          toEmail: company.users[0].email,
          toName: company.users[0].firstName,
          subject: `Your IT Manager has been assigned — ${admin.user.firstName} ${admin.user.lastName}`,
          html: `
            <p>Hi ${company.users[0].firstName},</p>
            <p>We're pleased to inform you that <strong>${admin.user.firstName} ${admin.user.lastName}</strong> has been assigned as your dedicated <strong>IT Manager</strong>.</p>
            <p>You can view their contact details in the <strong>IT Manager</strong> section of your dashboard.</p>
            <p>Feel free to reach out to them directly for any technical support needs.</p>
            <p>— Staxis Team</p>
          `,
        })
        .catch(() => {});
    }

    return { message: 'IT Manager assigned successfully', assignment };
  }

  async removeManager(
    companyId: string,
    adminId: string,
    requestingUserId: string,
  ) {
    await this.requireSuperAdmin(requestingUserId);

    const existing = await this.prisma.companyManager.findUnique({
      where: { companyId_adminId: { companyId, adminId } },
    });
    if (!existing) throw new NotFoundException('Assignment not found');

    await this.prisma.companyManager.delete({
      where: { companyId_adminId: { companyId, adminId } },
    });

    return { message: 'IT Manager removed successfully' };
  }

  async getMyManagers(companyId: string) {
    return this.getCompanyManagers(companyId);
  }

  // ─── Team management ──────────────────────────────────────────────────────

  async updateAdminRole(
    targetAdminId: string,
    newPosition: AdminPosition,
    requestingUserId: string,
  ) {
    await this.requireSuperAdmin(requestingUserId);

    const target = await this.prisma.admin.findUnique({
      where: { id: targetAdminId },
      include: { user: { select: { id: true } } },
    });
    if (!target) throw new NotFoundException('Admin not found');

    if (target.user.id === requestingUserId) {
      throw new ForbiddenException('You cannot change your own role');
    }

    const updated = await this.prisma.admin.update({
      where: { id: targetAdminId },
      data: { position: newPosition },
      include: {
        user: { select: { firstName: true, lastName: true } },
      },
    });

    return {
      message: `Role updated to ${newPosition}`,
      admin: {
        id: updated.id,
        position: updated.position,
        firstName: updated.user.firstName,
        lastName: updated.user.lastName,
      },
    };
  }

  async deleteAdmin(targetAdminId: string, requestingUserId: string) {
    await this.requireSuperAdmin(requestingUserId);

    const target = await this.prisma.admin.findUnique({
      where: { id: targetAdminId },
      include: {
        user: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    if (!target) throw new NotFoundException('Admin not found');

    if (target.user.id === requestingUserId) {
      throw new ForbiddenException('You cannot remove yourself from the team');
    }

    // Guard: never remove the last SUPER_ADMIN
    if (target.position === AdminPosition.SUPER_ADMIN) {
      const superAdminCount = await this.prisma.admin.count({
        where: {
          position: AdminPosition.SUPER_ADMIN,
          user: { isDeleted: false },
        },
      });
      if (superAdminCount <= 1) {
        throw new ForbiddenException(
          'Cannot remove the last Super Admin. Promote another admin first.',
        );
      }
    }

    // Soft-delete the user account
    await this.prisma.user.update({
      where: { id: target.user.id },
      data: { isDeleted: true, deletedAt: new Date(), refreshToken: null },
    });

    return {
      message: `${target.user.firstName} ${target.user.lastName} has been removed from the team`,
    };
  }
}
