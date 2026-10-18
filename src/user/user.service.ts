import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from 'src/prisma/prisma.service';
import { UpdateMeDto } from './dto/update-me.dto';
import { UpdateCompanyDto } from './dto/update-company.dto';
import { evaluateSubscription } from 'src/guards/subscription.util';
import {
  publicTransaction,
  transactionSelect,
} from 'src/payment/payment-snapshot.util';

@Injectable()
export class UserService {
  constructor(private prisma: PrismaService) {}

  /**
   * Lightweight subscription entitlement for the client to gate ticket creation
   * (and other paid features) *before* the user fills out a form. Uses the same
   * evaluateSubscription rule as SubscriptionGuard, so UI and API never disagree.
   * Billing support stays reachable even when locked out, mirroring the guard's
   * BILLING escape hatch.
   */
  async getSubscriptionStatus(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        role: true,
        company: {
          select: {
            status: true,
            paymentVerified: true,
            trialEndsAt: true,
            gracePeriodEndsAt: true,
          },
        },
      },
    });

    // Admins are never gated (matches SubscriptionGuard).
    if (user?.role === 'ADMIN') {
      return {
        allowed: true,
        inGrace: false,
        status: null,
        message: null,
        gracePeriodEndsAt: null,
        billingSupportAllowed: true,
      };
    }

    const ent = evaluateSubscription(user?.company ?? null);
    return {
      allowed: ent.allowed,
      inGrace: ent.inGrace,
      status: ent.status,
      message: ent.message,
      gracePeriodEndsAt: ent.gracePeriodEndsAt,
      // Billing/payment support is always reachable, even on a lapsed plan.
      billingSupportAllowed: true,
    };
  }

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        username: true,
        phoneNumber: true,
        image: true,
        dob: true,
        gender: true,
        address: true,
        city: true,
        state: true,
        country: true,
        role: true,
        onboardingCompleted: true,
        createdAt: true,
        admin: { select: { position: true } },
        company: {
          select: {
            id: true,
            name: true,
            websiteUrl: true,
            industry: true,
            companySize: true,
            companyPhone: true,
            logoUrl: true,
            address: true,
            city: true,
            state: true,
            country: true,
            rcNumber: true,
          },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    const { admin, ...rest } = user;
    return {
      ...rest,
      adminPosition: admin?.position ?? null,
    };
  }

  async updateMe(userId: string, dto: UpdateMeDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    // Prisma ignores `undefined`, so unsent fields are left untouched.
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        firstName: dto.firstName,
        lastName: dto.lastName,
        phoneNumber: dto.phoneNumber,
        address: dto.address,
        city: dto.city,
        state: dto.state,
        country: dto.country,
      },
    });

    return this.getMe(userId);
  }

  async updateMyCompany(userId: string, dto: UpdateCompanyDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    if (!user?.companyId) {
      throw new BadRequestException('You do not have a company to update');
    }

    // The slug is intentionally left untouched here — it's a stable identifier,
    // and regenerating it from a renamed company risks unique collisions.
    await this.prisma.company.update({
      where: { id: user.companyId },
      data: {
        name: dto.companyName,
        websiteUrl: dto.website,
        industry: dto.industry,
        companySize: dto.companySize,
        address: dto.address,
        city: dto.city,
        state: dto.state,
        country: dto.country,
        companyPhone: dto.companyPhone,
        rcNumber: dto.rcNumber,
      },
    });

    return this.getMe(userId);
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    confirmPassword: string,
  ) {
    if (newPassword !== confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (!user.password) {
      throw new BadRequestException(
        'This account uses social login. So password cannot be changed here',
      );
    }
    const isValid = await bcrypt.compare(currentPassword, user.password);
    if (!isValid) {
      throw new BadRequestException('Current password is incorrect');
    }
    const hashed = await bcrypt.hash(newPassword, 10);
    const changed = await this.prisma.user.updateMany({
      where: {
        id: userId,
        password: user.password,
        sessionVersion: user.sessionVersion,
        isDeleted: false,
      },
      data: {
        password: hashed,
        refreshToken: null,
        resetOTP: null,
        resetOTPExpiry: null,
        sessionVersion: { increment: 1 },
      },
    });
    if (changed.count !== 1)
      throw new BadRequestException('Please sign in again');
    return { message: 'Password changed successfully' };
  }

  async getDashboardData(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        company: {
          include: {
            transactions: {
              where: { status: { not: 'Hidden' } },
              select: transactionSelect,
              orderBy: { date: 'desc' },
              take: 5,
            },
            tickets: {
              where: { status: { not: 'CLOSED' } },
              select: { id: true },
            },
            managers: {
              include: {
                admin: {
                  include: {
                    user: {
                      select: {
                        firstName: true,
                        lastName: true,
                        email: true,
                        phoneNumber: true,
                        image: true,
                      },
                    },
                  },
                },
              },
              orderBy: { assignedAt: 'asc' },
              take: 3,
            },
          },
        },
      },
    });

    if (!user) throw new NotFoundException('User not found');

    const company = user.company;

    // ─── Parallel supplementary queries ──────────────────────────────────────
    let totalSpent = 0;
    let resolvedTicketsCount = 0;

    if (company) {
      const [spentAgg, resolvedCount] = await Promise.all([
        this.prisma.transaction.aggregate({
          where: { companyId: company.id, status: 'Paid' },
          _sum: { amount: true },
        }),
        this.prisma.ticket.count({
          where: {
            companyId: company.id,
            status: { in: ['RESOLVED', 'CLOSED'] },
          },
        }),
      ]);
      totalSpent = spentAgg._sum.amount ?? 0;
      resolvedTicketsCount = resolvedCount;
    }

    // ─── Resolve plan IDs → full plan objects ─────────────────────────────────
    let plans: any[] = [];
    if (company && company.selectedPlans.length > 0) {
      plans = await this.prisma.plan.findMany({
        where: { id: { in: company.selectedPlans } },
        select: {
          id: true,
          name: true,
          price: true,
          setupFee: true,
          features: true,
          highlight: true,
          responseTime: true,
          forLabel: true,
        },
      });
    }

    // ─── Shape managers for the response ─────────────────────────────────────
    const managers = (company?.managers ?? []).map((m) => ({
      id: m.id,
      adminId: m.adminId,
      position: m.admin.position,
      firstName: m.admin.user.firstName,
      lastName: m.admin.user.lastName,
      email: m.admin.user.email,
      phoneNumber: m.admin.user.phoneNumber,
      image: m.admin.user.image,
      assignedAt: m.assignedAt,
    }));

    return {
      company: company
        ? {
            id: company.id,
            name: company.name,
            logoUrl: company.logoUrl,
            createdAt: company.createdAt,
            plans,
            amount: company.amount,
            bundleDiscount: company.bundleDiscount,
            status: company.status,
            nextBilling: company.nextBilling,
            trialEndsAt: company.trialEndsAt,
            gracePeriodEndsAt: company.gracePeriodEndsAt,
            paymentVerified: company.paymentVerified,
            subscriptionType: company.subscriptionType,
          }
        : null,
      transactions: (company?.transactions ?? []).map((transaction) =>
        publicTransaction(transaction, userId),
      ),
      openTicketsCount: company?.tickets?.length ?? 0,
      resolvedTicketsCount,
      totalSpent,
      managers,
    };
  }

  async getTransactions(userId: string, page = 1, limit = 20) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });

    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const safePage = Math.max(page, 1);

    if (!user?.companyId) {
      return {
        transactions: [],
        total: 0,
        page: safePage,
        limit: safeLimit,
        hasMore: false,
      };
    }

    const [transactions, total] = await Promise.all([
      this.prisma.transaction.findMany({
        where: { companyId: user.companyId, status: { not: 'Hidden' } },
        select: transactionSelect,
        orderBy: { date: 'desc' },
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
      }),
      this.prisma.transaction.count({
        where: { companyId: user.companyId, status: { not: 'Hidden' } },
      }),
    ]);

    return {
      transactions: transactions.map((transaction) =>
        publicTransaction(transaction, userId),
      ),
      total,
      page: safePage,
      limit: safeLimit,
      hasMore: safePage * safeLimit < total,
    };
  }

  async getMyManagers(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    if (!user?.companyId) return { managers: [] };

    const managers = await this.prisma.companyManager.findMany({
      where: { companyId: user.companyId },
      include: {
        admin: {
          include: {
            user: {
              select: {
                firstName: true,
                lastName: true,
                email: true,
                phoneNumber: true,
                image: true,
              },
            },
          },
        },
      },
      orderBy: { assignedAt: 'asc' },
    });

    return {
      managers: managers.map((m) => ({
        id: m.id,
        adminId: m.adminId,
        position: m.admin.position,
        firstName: m.admin.user.firstName,
        lastName: m.admin.user.lastName,
        email: m.admin.user.email,
        phoneNumber: m.admin.user.phoneNumber,
        image: m.admin.user.image,
        assignedAt: m.assignedAt,
      })),
    };
  }
}
