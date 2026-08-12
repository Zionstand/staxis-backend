/** Campaign identifiers — persisted in DripEmailLog.campaign, so do not rename. */
export const CAMPAIGN = {
  ABANDONED_CHECKOUT: 'abandoned_checkout',
  STALLED_ONBOARDING: 'stalled_onboarding',
  WINBACK: 'winback',
} as const;

export type Campaign = (typeof CAMPAIGN)[keyof typeof CAMPAIGN];

/**
 * Day offsets from each campaign's anchor date. Ascending, and the last entry
 * is the final email a recipient will ever get for that campaign — the drip
 * terminates rather than running indefinitely.
 */
export const CAMPAIGN_STEPS: Record<Campaign, number[]> = {
  [CAMPAIGN.ABANDONED_CHECKOUT]: [1, 3, 7, 14, 30],
  [CAMPAIGN.STALLED_ONBOARDING]: [1, 3, 7, 14],
  [CAMPAIGN.WINBACK]: [3, 14, 45],
};

export const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Whole days elapsed since `anchor`. Negative anchors (future dates) yield a
 * negative result, which selects no step.
 */
export function daysSince(anchor: Date, now: Date): number {
  return Math.floor((now.getTime() - anchor.getTime()) / MS_PER_DAY);
}

/**
 * The step a recipient is due for: the highest offset that has already elapsed.
 *
 * Deliberately "highest elapsed" rather than "exact match". It makes the drip
 * self-healing (a cron that misses day 3 still sends step 3 on day 4) and means
 * a long-dormant record picked up on first deploy receives only the final
 * step once — not a five-email backlog blast. Returns null before the first
 * offset elapses.
 */
export function dueStep(steps: number[], elapsed: number): number | null {
  let due: number | null = null;
  for (const step of steps) {
    if (step <= elapsed) due = step;
  }
  return due;
}
