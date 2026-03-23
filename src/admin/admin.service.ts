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

@Injectable()
export class AdminService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  async createAdmin(createAdminDto: CreateAdminDto) {
    // Check if email already exists
    const existing = await this.prisma.user.findUnique({
      where: { email: createAdminDto.email },
    });
    if (existing) throw new ConflictException('Email already in use');

    // Hash password
    const hashedPassword = await bcrypt.hash(createAdminDto.password, 10);

    // Generate unique username
    let baseUsername = slugify(
      `${createAdminDto.firstName} ${createAdminDto.lastName}`,
      { lower: true },
    );
    let username = baseUsername;
    let counter = 1;
    while (await this.prisma.user.findUnique({ where: { username } })) {
      username = `${baseUsername}-${counter}`;
      counter++;
    }

    // Create user + admin record in a transaction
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

    // Resolve plan IDs → names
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
      selectedPlans: c.selectedPlans.map((id) => planMap[id] ?? id),
    }));

    return { companies: result };
  }

  async getStats() {
    const [revenueAgg, activeSubscribers, openTickets, recentTransactions] =
      await Promise.all([
        this.prisma.transaction.aggregate({ _sum: { amount: true } }),
        this.prisma.company.count({
          where: { status: 'ACTIVE', paymentVerified: true },
        }),
        this.prisma.ticket.count({ where: { status: 'OPEN' } }),
        this.prisma.transaction.findMany({
          orderBy: { date: 'desc' },
          take: 5,
          include: { company: { select: { name: true } } },
        }),
      ]);

    return {
      totalRevenue: revenueAgg._sum.amount ?? 0,
      activeSubscribers,
      openTickets,
      recentTransactions,
    };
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

    // Resolve plan IDs → full plan objects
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
      transactions: company.transactions,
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
    const admin = await this.prisma.admin.findFirst({
      where: { userId },
    });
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
    if (existing) throw new ConflictException('Already assigned as IT Manager for this company');

    const assignment = await this.prisma.companyManager.create({
      data: { companyId, adminId, assignedById: assignedByUserId },
    });

    // Notify the assigned admin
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

    // Notify the company's primary user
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

  // For the user-facing IT Manager page
  async getMyManagers(companyId: string) {
    return this.getCompanyManagers(companyId);
  }
}
