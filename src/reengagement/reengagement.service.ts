import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import {
  AbandonedCheckoutEmail,
  abandonedCheckoutSubject,
} from 'emails/abandoned-checkout-email';
import {
  StalledOnboardingEmail,
  stalledOnboardingSubject,
  type OnboardingStage,
} from 'emails/stalled-onboarding-email';
import { WinbackEmail, winbackSubject } from 'emails/winback-email';
import {
  CAMPAIGN,
  CAMPAIGN_STEPS,
  type Campaign,
  daysSince,
  dueStep,
} from './reengagement.constants';

/** One email a dry run would have sent. */
export interface DripPreviewRow {
  campaign: Campaign;
  step: number;
  userId: string;
  email: string;
  name: string;
  companyName: string | null;
  subject: string;
  /** Gmail clips messages over ~102KB — worth seeing before the first send. */
  htmlBytes: number;
}

export interface CampaignResult {
  campaign: Campaign;
  candidates: number;
  /** On a dry run this is the count that *would* be sent. */
  sent: number;
  skipped: number;
  failed: number;
  dryRun: boolean;
  /** Populated on dry runs only. */
  preview: DripPreviewRow[];
}

export interface RunOptions {
  /** Walk the full selection logic but send nothing and write no log rows. */
  dryRun?: boolean;
}

const emptyResult = (campaign: Campaign, dryRun: boolean): CampaignResult => ({
  campaign,
  candidates: 0,
  sent: 0,
  skipped: 0,
  failed: 0,
  dryRun,
  preview: [],
});

/** Only users who could actually receive mail are ever considered. */
const ELIGIBLE_USER = {
  isDeleted: false,
  emailVerified: true,
  marketingOptOut: false,
} as const;

const PRIMARY_USER_SELECT = {
  id: true,
  firstName: true,
  email: true,
} as const;

/**
 * A company row no longer proves the onboarding company step was completed.
 * `payment.service` auto-creates a placeholder when someone pays before
 * onboarding — name taken from the user's own full name, every other field
 * left null — so the real form can overwrite it later.
 *
 * `industry` is required by CreateCompanyDto and null on a placeholder, which
 * makes it the reliable discriminator. Without this, a paid-but-not-onboarded
 * user is told "You have set up <their own name> already. The last step is
 * choosing which services you want" — wrong step, and addressed to a person's
 * name as though it were their business.
 */
function onboardedCompany<T extends { industry: string | null }>(
  company: T | null | undefined,
): T | null {
  return company?.industry ? company : null;
}

/** Fictional data for sample sends — never sourced from a real record. */
const SAMPLE = {
  firstName: 'Tomiwa',
  companyName: 'Sample Company Ltd',
  planNames: ['Web Presence — Growth', 'IT Support — Business'],
  amount: 1_080_000,
  billingCycle: 'monthly',
  lapsedOn: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
};

@Injectable()
export class ReengagementService {
  private readonly logger = new Logger(ReengagementService.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  // ── Cron entry points ──────────────────────────────────────────────────────

  /**
   * Runs every day at 9:00 AM server time — deliberately an hour after the
   * three SchedulerService jobs, which all fire at 8 AM and send Mailjet
   * requests sequentially. Overlapping them would queue this behind those.
   */
  @Cron(CronExpression.EVERY_DAY_AT_9AM)
  async handleDailyDrips() {
    const results = await this.runAll();
    for (const r of results) {
      if (r.sent || r.failed) {
        this.logger.log(
          `[${r.campaign}] ${r.candidates} candidate(s) → ${r.sent} sent, ${r.skipped} skipped, ${r.failed} failed`,
        );
      }
    }
  }

  /** Mondays at 7:00 AM — funnel digest so the sales team can follow up by phone. */
  @Cron('0 7 * * 1')
  async handleWeeklyAdminDigest() {
    try {
      await this.sendAdminDigest();
    } catch (err) {
      this.logger.error(`Failed to send re-engagement digest: ${err}`);
    }
  }

  async runAll(opts: RunOptions = {}): Promise<CampaignResult[]> {
    // Sequential on purpose: all three hit the same Mailjet account, and a
    // burst of parallel sends is what gets a sender rate-limited.
    return [
      await this.runAbandonedCheckout(opts),
      await this.runStalledOnboarding(opts),
      await this.runWinback(opts),
    ];
  }

  // ── Segment A: onboarded, picked plans, never paid ────────────────────────

  /**
   * These companies sit at `status: ACTIVE, paymentVerified: false` — the state
   * SubscriptionGuard rejects with 402 on every write. They are locked out of
   * the product and no other job emails them.
   */
  async runAbandonedCheckout(opts: RunOptions = {}): Promise<CampaignResult> {
    const campaign = CAMPAIGN.ABANDONED_CHECKOUT;
    const now = new Date();
    const dryRun = !!opts.dryRun;
    const result = emptyResult(campaign, dryRun);
    const alreadySent = await this.sentSteps(campaign, dryRun);

    const companies = await this.prisma.company.findMany({
      where: {
        status: 'ACTIVE',
        paymentVerified: false,
        selectedPlans: { isEmpty: false },
        users: { some: { ...ELIGIBLE_USER, onboardingCompleted: true } },
      },
      select: {
        id: true,
        name: true,
        selectedPlans: true,
        amount: true,
        subscriptionType: true,
        isTrialUsed: true,
        planSelectedAt: true,
        createdAt: true,
        users: {
          where: { ...ELIGIBLE_USER, onboardingCompleted: true },
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: PRIMARY_USER_SELECT,
        },
      },
    });

    result.candidates = companies.length;
    if (!companies.length) return result;

    const planNameById = await this.resolvePlanNames(
      companies.flatMap((c) => c.selectedPlans),
    );

    for (const company of companies) {
      const user = company.users[0];
      if (!user) {
        result.skipped++;
        continue;
      }

      // planSelectedAt is null for companies created before this field existed;
      // createdAt is the stable fallback since onboarding follows signup closely.
      const anchor = company.planSelectedAt ?? company.createdAt;
      const step = dueStep(CAMPAIGN_STEPS[campaign], daysSince(anchor, now));
      if (step === null) {
        result.skipped++;
        continue;
      }

      await this.dispatch(
        { dryRun, alreadySent, result },
        {
          campaign,
          step,
          user,
          companyId: company.id,
          companyName: company.name,
        },
        () => {
          const offerTrial = !company.isTrialUsed;
          const planNames = company.selectedPlans
            .map((id) => planNameById.get(id))
            .filter((n): n is string => Boolean(n));

          return {
            subject: abandonedCheckoutSubject(step, company.name, offerTrial),
            html: AbandonedCheckoutEmail({
              firstName: user.firstName,
              companyName: company.name,
              planNames,
              amount: company.amount,
              billingCycle: company.subscriptionType,
              step,
              offerTrial,
              payUrl: this.frontendUrl('/billing'),
              trialUrl: this.frontendUrl('/onboarding?step=plan&trial=1'),
              unsubscribeUrl: this.unsubscribeUrl(user.id),
            }),
          };
        },
      );
    }

    return result;
  }

  // ── Segment B: signed up, never finished onboarding ───────────────────────

  async runStalledOnboarding(opts: RunOptions = {}): Promise<CampaignResult> {
    const campaign = CAMPAIGN.STALLED_ONBOARDING;
    const now = new Date();
    const dryRun = !!opts.dryRun;
    const result = emptyResult(campaign, dryRun);
    const alreadySent = await this.sentSteps(campaign, dryRun);

    const users = await this.prisma.user.findMany({
      where: { ...ELIGIBLE_USER, onboardingCompleted: false, role: 'CLIENT' },
      select: {
        ...PRIMARY_USER_SELECT,
        createdAt: true,
        companyId: true,
        company: {
          select: { name: true, industry: true, selectedPlans: true },
        },
      },
    });

    result.candidates = users.length;

    for (const user of users) {
      const step = dueStep(
        CAMPAIGN_STEPS[campaign],
        daysSince(user.createdAt, now),
      );
      if (step === null) {
        result.skipped++;
        continue;
      }

      await this.dispatch(
        { dryRun, alreadySent, result },
        {
          campaign,
          step,
          user,
          companyId: user.companyId,
          companyName: user.company?.name ?? null,
        },
        () => {
          const onboarded = onboardedCompany(user.company);
          const stage: OnboardingStage = onboarded ? 'plan' : 'company';

          return {
            subject: stalledOnboardingSubject(step, stage),
            html: StalledOnboardingEmail({
              firstName: user.firstName,
              stage,
              step,
              companyName: onboarded?.name ?? null,
              onboardingUrl: this.frontendUrl('/onboarding'),
              unsubscribeUrl: this.unsubscribeUrl(user.id),
            }),
          };
        },
      );
    }

    return result;
  }

  // ── Segment C: lapsed subscribers past their grace window ─────────────────

  /**
   * Picks up where SchedulerService's grace-period emails stop: these customers
   * have already lost access, so the ask is win-back, not "renew to avoid
   * interruption".
   */
  async runWinback(opts: RunOptions = {}): Promise<CampaignResult> {
    const campaign = CAMPAIGN.WINBACK;
    const now = new Date();
    const dryRun = !!opts.dryRun;
    const result = emptyResult(campaign, dryRun);
    const alreadySent = await this.sentSteps(campaign, dryRun);

    const companies = await this.prisma.company.findMany({
      where: {
        status: 'PAST_DUE',
        gracePeriodEndsAt: { not: null, lt: now },
        users: { some: ELIGIBLE_USER },
      },
      select: {
        id: true,
        name: true,
        amount: true,
        selectedPlans: true,
        gracePeriodEndsAt: true,
        users: {
          where: ELIGIBLE_USER,
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: PRIMARY_USER_SELECT,
        },
        invoices: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { planNames: true, total: true },
        },
      },
    });

    result.candidates = companies.length;
    if (!companies.length) return result;

    const planNameById = await this.resolvePlanNames(
      companies.flatMap((c) => c.selectedPlans),
    );

    for (const company of companies) {
      const user = company.users[0];
      const lapsedOn = company.gracePeriodEndsAt;
      if (!user || !lapsedOn) {
        result.skipped++;
        continue;
      }

      const step = dueStep(CAMPAIGN_STEPS[campaign], daysSince(lapsedOn, now));
      if (step === null) {
        result.skipped++;
        continue;
      }

      await this.dispatch(
        { dryRun, alreadySent, result },
        {
          campaign,
          step,
          user,
          companyId: company.id,
          companyName: company.name,
        },
        () => {
          const lastInvoice = company.invoices[0];
          const planNames = lastInvoice?.planNames?.length
            ? lastInvoice.planNames
            : company.selectedPlans
                .map((id) => planNameById.get(id))
                .filter((n): n is string => Boolean(n));

          return {
            subject: winbackSubject(step, company.name),
            html: WinbackEmail({
              firstName: user.firstName,
              companyName: company.name,
              planNames,
              amount: lastInvoice?.total ?? company.amount,
              lapsedOn,
              step,
              renewUrl: this.frontendUrl('/billing'),
              unsubscribeUrl: this.unsubscribeUrl(user.id),
            }),
          };
        },
      );
    }

    return result;
  }

  // ── Exactly-once send bookkeeping ─────────────────────────────────────────

  /**
   * The single place a drip email is either sent or previewed, so a dry run
   * cannot drift from the live path — both reach here having gone through the
   * identical query, anchor and step selection above.
   *
   * `render` is a thunk because building the HTML is wasted work for the
   * recipients we skip, which on a steady-state daily run is most of them.
   */
  private async dispatch(
    ctx: {
      dryRun: boolean;
      alreadySent: Set<string>;
      result: CampaignResult;
    },
    msg: {
      campaign: Campaign;
      step: number;
      user: { id: string; firstName: string; email: string };
      companyId: string | null;
      companyName: string | null;
    },
    render: () => { subject: string; html: string },
  ): Promise<void> {
    const { dryRun, alreadySent, result } = ctx;
    const { campaign, step, user } = msg;

    if (dryRun) {
      // Mirrors what claim() would reject, without writing anything.
      if (alreadySent.has(`${user.id}:${step}`)) {
        result.skipped++;
        return;
      }

      // Rendered even though nothing is sent — a template that throws or
      // balloons past Gmail's clip threshold is exactly what a dry run is for.
      const { subject, html } = render();
      result.preview.push({
        campaign,
        step,
        userId: user.id,
        email: user.email,
        name: user.firstName,
        companyName: msg.companyName,
        subject,
        htmlBytes: Buffer.byteLength(html, 'utf8'),
      });
      result.sent++;
      return;
    }

    if (
      !(await this.claim(campaign, user.id, step, msg.companyId, user.email))
    ) {
      result.skipped++;
      return;
    }

    const { subject, html } = render();
    const ok = await this.mail.sendMail({
      toEmail: user.email,
      toName: user.firstName,
      subject,
      html,
    });

    await this.settle(ok, campaign, user.id, step, result);
  }

  /**
   * Every (user, step) already sent for a campaign, as `userId:step` keys.
   *
   * Only loaded for dry runs — the live path relies on the atomic claim below
   * instead, since a preloaded snapshot would go stale against a concurrent
   * replica mid-run.
   */
  private async sentSteps(
    campaign: Campaign,
    dryRun: boolean,
  ): Promise<Set<string>> {
    if (!dryRun) return new Set();

    const rows = await this.prisma.dripEmailLog.findMany({
      where: { campaign },
      select: { userId: true, step: true },
    });
    return new Set(rows.map((r) => `${r.userId}:${r.step}`));
  }

  /**
   * Claims a (campaign, user, step) slot by writing the log row *before*
   * sending. The @@unique constraint on DripEmailLog is what makes this safe
   * across cron re-runs, container restarts (entrypoint.sh re-runs on every
   * boot) and multiple API replicas — @nestjs/schedule has no distributed lock,
   * so every replica would otherwise send the same email.
   *
   * Returns false when the slot is already taken.
   */
  private async claim(
    campaign: Campaign,
    userId: string,
    step: number,
    companyId: string | null,
    email: string,
  ): Promise<boolean> {
    const existing = await this.prisma.dripEmailLog.findFirst({
      where: { campaign, userId, step },
      select: { id: true },
    });
    if (existing) return false;

    try {
      await this.prisma.dripEmailLog.create({
        data: { campaign, userId, step, companyId, email },
      });
      return true;
    } catch {
      // Unique violation — another replica claimed this slot between our check
      // and write. Safe to skip.
      return false;
    }
  }

  /** Releases a claim so a failed send is retried on the next run. */
  private async settle(
    ok: boolean,
    campaign: Campaign,
    userId: string,
    step: number,
    result: CampaignResult,
  ): Promise<void> {
    if (ok) {
      result.sent++;
      return;
    }
    result.failed++;
    try {
      await this.prisma.dripEmailLog.deleteMany({
        where: { campaign, userId, step },
      });
    } catch (err) {
      this.logger.error(
        `Failed to release drip claim ${campaign}/${userId}/${step}: ${err}`,
      );
    }
  }

  // ── Samples ───────────────────────────────────────────────────────────────

  /**
   * Renders the campaign templates with dummy data and mails them to one
   * nominated address. Touches no customer record and writes no log row, so
   * copy and rendering can be reviewed in a real inbox — which is the only
   * place client quirks (Gmail clipping, Outlook table handling) actually show
   * up — without any risk of reaching a real recipient.
   */
  async sendSamples(
    to: string,
    only: { campaign?: Campaign; step?: number } = {},
  ): Promise<{ to: string; sent: number; failed: number; items: string[] }> {
    const variants = this.sampleVariants().filter(
      (v) =>
        (!only.campaign || v.campaign === only.campaign) &&
        (only.step === undefined || v.step === only.step),
    );

    const items: string[] = [];
    let sent = 0;
    let failed = 0;

    for (const v of variants) {
      // Prefixed so a sample can never be mistaken for real mail in the
      // reviewer's inbox — the live subject follows immediately after.
      const ok = await this.mail.sendMail({
        toEmail: to,
        toName: SAMPLE.firstName,
        subject: `[SAMPLE] ${v.subject}`,
        html: v.html,
      });

      if (ok) sent++;
      else failed++;
      items.push(
        `${v.campaign} step ${v.step}${v.note ? ` (${v.note})` : ''} — ${ok ? 'sent' : 'FAILED'}`,
      );
    }

    this.logger.log(`Sent ${sent} sample email(s) to ${to} (${failed} failed)`);
    return { to, sent, failed, items };
  }

  /**
   * Every renderable variant, derived from CAMPAIGN_STEPS so a new step is
   * automatically previewable rather than silently missing from samples.
   */
  private sampleVariants(): {
    campaign: Campaign;
    step: number;
    note?: string;
    subject: string;
    html: string;
  }[] {
    const unsubscribeUrl = this.unsubscribeUrl('sample-user-id');
    const payUrl = this.frontendUrl('/billing');

    const abandoned = CAMPAIGN_STEPS[CAMPAIGN.ABANDONED_CHECKOUT].map(
      (step) => {
        // Only step 14+ changes on this flag, so exercise the trial pivot there
        // and the payment CTA everywhere else.
        const offerTrial = step === 14;
        return {
          campaign: CAMPAIGN.ABANDONED_CHECKOUT,
          step,
          note: offerTrial ? 'free-trial pivot' : undefined,
          subject: abandonedCheckoutSubject(
            step,
            SAMPLE.companyName,
            offerTrial,
          ),
          html: AbandonedCheckoutEmail({
            firstName: SAMPLE.firstName,
            companyName: SAMPLE.companyName,
            planNames: SAMPLE.planNames,
            amount: SAMPLE.amount,
            billingCycle: SAMPLE.billingCycle,
            step,
            offerTrial,
            payUrl,
            trialUrl: this.frontendUrl('/onboarding?step=plan&trial=1'),
            unsubscribeUrl,
          }),
        };
      },
    );

    const stalled = CAMPAIGN_STEPS[CAMPAIGN.STALLED_ONBOARDING].map(
      (step, i) => {
        // Alternate the stage so both wordings appear across the set.
        const stage: OnboardingStage = i % 2 === 0 ? 'company' : 'plan';
        return {
          campaign: CAMPAIGN.STALLED_ONBOARDING,
          step,
          note: `${stage} stage`,
          subject: stalledOnboardingSubject(step, stage),
          html: StalledOnboardingEmail({
            firstName: SAMPLE.firstName,
            stage,
            step,
            companyName: stage === 'plan' ? SAMPLE.companyName : null,
            onboardingUrl: this.frontendUrl('/onboarding'),
            unsubscribeUrl,
          }),
        };
      },
    );

    const winback = CAMPAIGN_STEPS[CAMPAIGN.WINBACK].map((step) => ({
      campaign: CAMPAIGN.WINBACK,
      step,
      subject: winbackSubject(step, SAMPLE.companyName),
      html: WinbackEmail({
        firstName: SAMPLE.firstName,
        companyName: SAMPLE.companyName,
        planNames: SAMPLE.planNames,
        amount: SAMPLE.amount,
        lapsedOn: SAMPLE.lapsedOn,
        step,
        renewUrl: payUrl,
        unsubscribeUrl,
      }),
    }));

    return [...abandoned, ...stalled, ...winback];
  }

  // ── Unsubscribe ───────────────────────────────────────────────────────────

  /**
   * Stateless unsubscribe link: an HMAC of the user id keyed by JWT_SECRET.
   * No extra column, no expiry to manage, and unforgeable without the secret.
   */
  private unsubscribeToken(userId: string): string {
    return createHmac('sha256', process.env.JWT_SECRET ?? '')
      .update(`unsubscribe:${userId}`)
      .digest('hex')
      .slice(0, 32);
  }

  private unsubscribeUrl(userId: string): string {
    const base = (
      process.env.BACKEND_URL ?? `http://localhost:${process.env.PORT ?? 10000}`
    ).replace(/\/$/, '');
    const token = this.unsubscribeToken(userId);
    return `${base}/reengagement/unsubscribe?u=${userId}&t=${token}`;
  }

  verifyUnsubscribeToken(userId: string, token: string): boolean {
    const expected = Buffer.from(this.unsubscribeToken(userId));
    const given = Buffer.from(token ?? '');
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  async optOut(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) return false;

    await this.prisma.user.update({
      where: { id: userId },
      data: { marketingOptOut: true },
    });
    this.logger.log(`User ${userId} opted out of re-engagement emails`);
    return true;
  }

  // ── Admin reporting ───────────────────────────────────────────────────────

  /**
   * The funnel behind the campaigns, with phone numbers attached. For a
   * Nigerian B2B sale a call from the team converts better than a fifth email,
   * so this is the endpoint that actually earns the revenue.
   */
  async getFunnel() {
    const now = new Date();

    const [abandonedCheckout, stalledOnboarding, lapsed] = await Promise.all([
      this.prisma.company.findMany({
        where: {
          status: 'ACTIVE',
          paymentVerified: false,
          selectedPlans: { isEmpty: false },
        },
        select: {
          id: true,
          name: true,
          companyPhone: true,
          amount: true,
          subscriptionType: true,
          selectedPlans: true,
          isTrialUsed: true,
          planSelectedAt: true,
          createdAt: true,
          users: {
            where: { isDeleted: false },
            orderBy: { createdAt: 'asc' },
            take: 1,
            select: {
              firstName: true,
              lastName: true,
              email: true,
              phoneNumber: true,
              marketingOptOut: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.user.findMany({
        where: { isDeleted: false, onboardingCompleted: false, role: 'CLIENT' },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phoneNumber: true,
          emailVerified: true,
          marketingOptOut: true,
          createdAt: true,
          company: {
            select: {
              id: true,
              name: true,
              industry: true,
              companyPhone: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.company.findMany({
        where: {
          status: 'PAST_DUE',
          gracePeriodEndsAt: { not: null, lt: now },
        },
        select: {
          id: true,
          name: true,
          companyPhone: true,
          amount: true,
          gracePeriodEndsAt: true,
          users: {
            where: { isDeleted: false },
            orderBy: { createdAt: 'asc' },
            take: 1,
            select: {
              firstName: true,
              lastName: true,
              email: true,
              phoneNumber: true,
              marketingOptOut: true,
            },
          },
        },
        orderBy: { gracePeriodEndsAt: 'desc' },
      }),
    ]);

    const planNameById = await this.resolvePlanNames(
      abandonedCheckout.flatMap((c) => c.selectedPlans),
    );

    return {
      counts: {
        abandonedCheckout: abandonedCheckout.length,
        stalledOnboarding: stalledOnboarding.length,
        lapsed: lapsed.length,
      },
      // Revenue sitting in the abandoned-checkout segment.
      pipelineValue: abandonedCheckout.reduce((sum, c) => sum + c.amount, 0),
      abandonedCheckout: abandonedCheckout.map((c) => ({
        companyId: c.id,
        companyName: c.name,
        phone: c.users[0]?.phoneNumber ?? c.companyPhone,
        contact: c.users[0]
          ? `${c.users[0].firstName} ${c.users[0].lastName}`
          : null,
        email: c.users[0]?.email ?? null,
        optedOut: c.users[0]?.marketingOptOut ?? false,
        planNames: c.selectedPlans
          .map((id) => planNameById.get(id))
          .filter(Boolean),
        amount: c.amount,
        billingCycle: c.subscriptionType,
        trialAvailable: !c.isTrialUsed,
        daysStalled: daysSince(c.planSelectedAt ?? c.createdAt, now),
      })),
      stalledOnboarding: stalledOnboarding.map((u) => ({
        userId: u.id,
        contact: `${u.firstName} ${u.lastName}`,
        email: u.email,
        emailVerified: u.emailVerified,
        optedOut: u.marketingOptOut,
        phone: u.phoneNumber ?? u.company?.companyPhone ?? null,
        companyName: u.company?.name ?? null,
        stage: onboardedCompany(u.company) ? 'plan' : 'company',
        /** True when the company row is a payment-created placeholder. */
        placeholderCompany: !!u.company && !onboardedCompany(u.company),
        daysStalled: daysSince(u.createdAt, now),
      })),
      lapsed: lapsed.map((c) => ({
        companyId: c.id,
        companyName: c.name,
        phone: c.users[0]?.phoneNumber ?? c.companyPhone,
        contact: c.users[0]
          ? `${c.users[0].firstName} ${c.users[0].lastName}`
          : null,
        email: c.users[0]?.email ?? null,
        optedOut: c.users[0]?.marketingOptOut ?? false,
        amount: c.amount,
        lapsedOn: c.gracePeriodEndsAt,
        daysLapsed: c.gracePeriodEndsAt
          ? daysSince(c.gracePeriodEndsAt, now)
          : null,
      })),
    };
  }

  async getLogs(campaign?: string, take = 100) {
    return this.prisma.dripEmailLog.findMany({
      where: campaign ? { campaign } : undefined,
      orderBy: { sentAt: 'desc' },
      take: Math.min(take, 500),
      select: {
        id: true,
        campaign: true,
        step: true,
        email: true,
        sentAt: true,
        companyId: true,
        user: { select: { id: true, firstName: true, lastName: true } },
      },
    });
  }

  async sendAdminDigest(): Promise<void> {
    const funnel = await this.getFunnel();
    const { counts } = funnel;

    if (
      !counts.abandonedCheckout &&
      !counts.stalledOnboarding &&
      !counts.lapsed
    ) {
      this.logger.log('Re-engagement digest skipped — funnel is empty');
      return;
    }

    const row = (label: string, value: string) =>
      `<tr><td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;color:#475569;">${label}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;font-weight:700;color:#0f172a;text-align:right;">${value}</td></tr>`;

    const callList = funnel.abandonedCheckout
      .filter((c) => c.phone)
      .slice(0, 15)
      .map(
        (c) =>
          `<tr>
            <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;color:#0f172a;">${c.companyName}</td>
            <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;color:#475569;">${c.contact ?? '—'}</td>
            <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;color:#475569;">${c.phone}</td>
            <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;color:#475569;text-align:right;">₦${c.amount.toLocaleString('en-NG')}</td>
            <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;color:#475569;text-align:right;">${c.daysStalled}d</td>
          </tr>`,
      )
      .join('');

    await this.mail.sendAdminMail({
      subject: `Staxis re-engagement funnel — ${counts.abandonedCheckout} unpaid, ${counts.stalledOnboarding} stalled, ${counts.lapsed} lapsed`,
      html: `
      <div style="font-family:'Inter',Arial,sans-serif;max-width:720px;margin:0 auto;">
        <h2 style="color:#0f172a;font-size:20px;margin:0 0 4px 0;">Weekly Re-engagement Funnel</h2>
        <p style="color:#64748b;font-size:13px;margin:0 0 24px 0;">Week of ${new Date().toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' })}</p>

        <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;margin-bottom:28px;">
          ${row('Onboarded, plans chosen, never paid', String(counts.abandonedCheckout))}
          ${row('Signed up, onboarding unfinished', String(counts.stalledOnboarding))}
          ${row('Lapsed past grace period', String(counts.lapsed))}
          ${row('Pipeline value at risk', `₦${funnel.pipelineValue.toLocaleString('en-NG')}`)}
        </table>

        ${
          callList
            ? `<h3 style="color:#0f172a;font-size:15px;margin:0 0 10px 0;">Call list — highest intent first</h3>
        <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;">
          <tr style="background:#f8fafc;">
            <th align="left" style="padding:8px 12px;font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;">Company</th>
            <th align="left" style="padding:8px 12px;font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;">Contact</th>
            <th align="left" style="padding:8px 12px;font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;">Phone</th>
            <th align="right" style="padding:8px 12px;font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;">Value</th>
            <th align="right" style="padding:8px 12px;font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;">Stalled</th>
          </tr>
          ${callList}
        </table>`
            : ''
        }

        <p style="color:#94a3b8;font-size:12px;margin:24px 0 0 0;">
          Full breakdown in the admin dashboard under Re-engagement.
        </p>
      </div>`,
    });

    this.logger.log('Re-engagement digest sent to admin');
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  /** One lookup for every plan id across the batch, rather than per company. */
  private async resolvePlanNames(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();

    const plans = await this.prisma.plan.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(plans.map((p) => [p.id, p.name]));
  }

  private frontendUrl(path: string): string {
    // FRONTEND_URL is a comma-separated allow-list for CORS; the first entry is
    // the canonical public origin.
    const base = (process.env.FRONTEND_URL ?? '')
      .split(',')[0]
      .trim()
      .replace(/\/$/, '');
    return `${base}${path}`;
  }
}
