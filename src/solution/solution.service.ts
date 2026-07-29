import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';

/**
 * Marketing solution pages are backed by the live plan catalogue — the same
 * Track/Plan/TrackFeature rows the admin edits at /a/plans and that onboarding
 * charges against. Nothing here is a second copy of the pricing: change a plan
 * once and the solution page, the onboarding picker, and the invoice all move
 * together.
 *
 * Only the catalogue-derived sections are served from here (pricing tiers, the
 * comparison table, the track's own copy). The editorial sections of the page —
 * hero headline, the live-ops panel, use cases, client story, add-ons, FAQ, CTA
 * — have no representation in the database and stay with the renderer.
 */

// Route slug → Track.title. Tracks have no slug column, and the four marketing
// routes are fixed files under app/(marketing)/solutions/, so the mapping is
// pinned here rather than guessed from the title. If a track is renamed in the
// admin UI, update the title on the right — the slug on the left is a URL and
// must not change.
const SLUG_TO_TRACK_TITLE: Record<string, string> = {
  'business-it': 'Business IT Management',
  'digital-systems': 'Digital Systems Management',
  'data-analytics': 'Data & Analytics',
  'ai-operations': 'AI Operations and Automations',
};

const TRACK_TITLE_TO_SLUG: Record<string, string> = Object.fromEntries(
  Object.entries(SLUG_TO_TRACK_TITLE).map(([slug, title]) => [title, slug]),
);

const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;

/** "₦185,000" for a priced plan, "₦185k" in the tighter comparison header. */
const nairaShort = (n: number) =>
  n >= 1000 && n % 1000 === 0 ? `₦${Math.round(n / 1000)}k` : naira(n);

type PlanRow = {
  id: string;
  name: string;
  price: number;
  setupFee: number | null;
  forLabel: string;
  features: string[];
  highlight: boolean;
  isCustom: boolean;
  responseTime: string;
  paystackMonthlyId: string | null;
  order: number;
};

@Injectable()
export class SolutionService {
  constructor(private prisma: PrismaService) {}

  /** Slugs this endpoint can serve, for callers that want to enumerate. */
  listSlugs() {
    return Object.entries(SLUG_TO_TRACK_TITLE).map(([slug, title]) => ({
      slug,
      title,
    }));
  }

  async getBySlug(slug: string) {
    const title = SLUG_TO_TRACK_TITLE[slug];
    if (!title) throw new NotFoundException('Solution page not found');

    const track = await this.prisma.track.findFirst({
      where: { title },
      include: {
        plans: { where: { isActive: true }, orderBy: { order: 'asc' } },
        features: {
          orderBy: { order: 'asc' },
          include: {
            values: { select: { planId: true, included: true, value: true } },
          },
        },
      },
    });

    if (!track) throw new NotFoundException('Solution page not found');

    const plans = track.plans as PlanRow[];

    return {
      slug,
      trackId: track.id,
      breadcrumb: track.title,
      track: {
        label: track.label,
        title: track.title,
        subtitle: track.subtitle,
        color: track.color,
        order: track.order,
      },
      hero: this.buildHero(track.subtitle, plans),
      pricing: { tiers: plans.map((p, i) => this.buildTier(p, i, track.id)) },
      compare: this.buildCompare(plans, track.features),
      related: await this.buildRelated(track.id),
    };
  }

  // ── Section builders ──────────────────────────────────────────────────────

  /**
   * The hero's factual half: the track's own subtitle, plus price pills read off
   * the cheapest priced plan. The headline and the live-ops panel are editorial
   * and are not produced here.
   */
  private buildHero(subtitle: string, plans: PlanRow[]) {
    const priced = plans.filter((p) => !p.isCustom && p.price > 0);
    const cheapest = priced.reduce<PlanRow | null>(
      (min, p) => (!min || p.price < min.price ? p : min),
      null,
    );
    const withSetup = priced.find((p) => p.setupFee && p.setupFee > 0);

    const pills: { pre?: string; strong?: string; post?: string }[] = [];
    if (cheapest) {
      pills.push({ pre: 'From ', strong: naira(cheapest.price), post: '/mo' });
    }
    if (withSetup?.setupFee) {
      pills.push({
        pre: '+ ',
        strong: nairaShort(withSetup.setupFee),
        post: ' one-time setup',
      });
    }
    if (plans.some((p) => p.isCustom)) {
      pills.push({ pre: 'Enterprise ', strong: 'scoped per engagement' });
    }

    return { sub: subtitle, pills };
  }

  /**
   * One pricing card per plan. `forLabel` is the admin's own "who it's for"
   * line and is used verbatim. Custom plans render as "Custom pricing" with no
   * /month unit, matching the onboarding plan picker.
   */
  private buildTier(plan: PlanRow, index: number, trackId: string) {
    return {
      // Checkout identity. `planId` is the real Plan UUID the payment flow
      // charges against, and `priceValue` is the raw monthly figure the billing
      // cycle multiplies — `price` below is a formatted string and must never be
      // parsed back into a number.
      planId: plan.id,
      // Required by the onboarding hand-off: PlanForm restores a saved checkout
      // keyed by track id, and silently pre-selects nothing if the key is
      // anything else. See CheckoutModal.savePendingCheckout.
      trackId,
      priceValue: plan.price,
      setupFeeValue: plan.setupFee ?? 0,
      isCustom: plan.isCustom,
      paystackMonthlyId: plan.paystackMonthlyId ?? null,

      name: `Tier ${String(index + 1).padStart(2, '0')}`,
      title: plan.name,
      who: plan.forLabel,
      price: plan.isCustom ? 'Custom pricing' : naira(plan.price),
      per: plan.isCustom ? undefined : '/month',
      priceSmall: plan.isCustom || undefined,
      setup: plan.isCustom
        ? 'Custom scope · Custom setup'
        : plan.setupFee && plan.setupFee > 0
          ? `+ ${naira(plan.setupFee)} one-time setup`
          : plan.responseTime
            ? `Incident response: ${plan.responseTime}`
            : '',
      featured: plan.highlight || undefined,
      badge: plan.highlight ? 'Most popular' : undefined,
      items: plan.features,
      ctaPrimary: plan.isCustom ? 'Request custom proposal' : 'Get started',
    };
  }

  /**
   * The comparison table. TrackFeature has no category column, so every row goes
   * into a single group — the renderer needs at least one category header, and
   * inventing sub-categories here would be guessing at the admin's intent.
   *
   * A missing TrackFeatureValue means "not included", so an admin who adds a
   * feature row without filling every cell gets an em dash rather than a hole.
   */
  private buildCompare(
    plans: PlanRow[],
    features: {
      name: string;
      values: { planId: string; included: boolean; value: string | null }[];
    }[],
  ) {
    const columns = plans.map((p) => ({
      name: p.name,
      price: p.isCustom ? 'Custom' : nairaShort(p.price),
      per: p.isCustom ? undefined : '/mo',
      featured: p.highlight || undefined,
    }));

    const rows = features.map((f) => {
      const byPlan = new Map(f.values.map((v) => [v.planId, v]));
      const cells = plans.map((p) => {
        const v = byPlan.get(p.id);
        if (!v?.included) return '—';
        return v.value?.trim() || '✓';
      });
      return [f.name, ...cells] as [string, ...string[]];
    });

    return {
      columns,
      groups: rows.length ? [{ category: 'Plan comparison', rows }] : [],
    };
  }

  /**
   * The other three tracks, with a real "from" price each rather than a
   * hardcoded label that drifts the moment a plan is repriced.
   */
  private async buildRelated(currentTrackId: string) {
    const others = await this.prisma.track.findMany({
      where: { id: { not: currentTrackId } },
      orderBy: { order: 'asc' },
      include: {
        plans: {
          where: { isActive: true, isCustom: false },
          orderBy: { price: 'asc' },
          take: 1,
          select: { price: true },
        },
      },
    });

    return {
      cards: others
        .filter((t) => TRACK_TITLE_TO_SLUG[t.title])
        .map((t) => ({
          num: t.label,
          title: t.title,
          blurb: t.subtitle,
          priceLabel: t.plans[0]
            ? `From ${naira(t.plans[0].price)}/mo`
            : 'Custom pricing',
          href: `/solutions/${TRACK_TITLE_TO_SLUG[t.title]}`,
        })),
    };
  }
}
