import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from 'src/prisma/prisma.service';

@Injectable()
export class UserService {
  constructor(private prisma: PrismaService) {}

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
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashed },
    });
    return { message: 'Password changed successfully' };
  }

  async getDashboardData(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        company: {
          include: {
            transactions: {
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
          where: { companyId: company.id },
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
            paymentVerified: company.paymentVerified,
            subscriptionType: company.subscriptionType,
          }
        : null,
      transactions: company?.transactions ?? [],
      openTicketsCount: company?.tickets?.length ?? 0,
      resolvedTicketsCount,
      totalSpent,
      managers,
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
