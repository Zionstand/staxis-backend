import {
  CAMPAIGN_STEPS,
  CAMPAIGN,
  daysSince,
  dueStep,
  MS_PER_DAY,
} from './reengagement.constants';

const STEPS = CAMPAIGN_STEPS[CAMPAIGN.ABANDONED_CHECKOUT]; // [1, 3, 7, 14, 30]

describe('daysSince', () => {
  const now = new Date('2026-08-12T09:00:00Z');

  it('counts whole elapsed days', () => {
    expect(daysSince(new Date('2026-08-12T08:00:00Z'), now)).toBe(0);
    expect(daysSince(new Date('2026-08-11T09:00:00Z'), now)).toBe(1);
    expect(daysSince(new Date('2026-07-13T09:00:00Z'), now)).toBe(30);
  });

  it('returns negative for future anchors so no step is selected', () => {
    const future = new Date(now.getTime() + MS_PER_DAY);
    expect(daysSince(future, now)).toBeLessThan(0);
    expect(dueStep(STEPS, daysSince(future, now))).toBeNull();
  });
});

describe('dueStep', () => {
  it('sends nothing before the first offset elapses', () => {
    expect(dueStep(STEPS, 0)).toBeNull();
    expect(dueStep(STEPS, -5)).toBeNull();
  });

  it('selects a step on the day it lands', () => {
    expect(dueStep(STEPS, 1)).toBe(1);
    expect(dueStep(STEPS, 3)).toBe(3);
    expect(dueStep(STEPS, 30)).toBe(30);
  });

  it('holds the previous step between offsets, so a repeat run re-sends nothing', () => {
    // Day 4-6 all resolve to step 3, which is already claimed in DripEmailLog.
    expect(dueStep(STEPS, 4)).toBe(3);
    expect(dueStep(STEPS, 5)).toBe(3);
    expect(dueStep(STEPS, 6)).toBe(3);
  });

  it('self-heals a missed run by still sending the step the next day', () => {
    // Cron did not run on day 7; day 8 still resolves to step 7.
    expect(dueStep(STEPS, 8)).toBe(7);
  });

  it('gives a long-dormant record only the final step, not a backlog blast', () => {
    // First deploy picking up a 200-day-old abandoned signup.
    expect(dueStep(STEPS, 200)).toBe(30);
    expect(dueStep(STEPS, 5000)).toBe(30);
  });

  it('terminates — never returns a step beyond the last offset', () => {
    for (const elapsed of [30, 31, 90, 365]) {
      expect(dueStep(STEPS, elapsed)).toBe(30);
    }
  });
});

describe('campaign definitions', () => {
  it('keeps every step list ascending so dueStep picks the highest elapsed', () => {
    for (const steps of Object.values(CAMPAIGN_STEPS)) {
      expect(steps).toEqual([...steps].sort((a, b) => a - b));
      expect(new Set(steps).size).toBe(steps.length);
    }
  });

  it('starts winback after the 7-day grace window has closed', () => {
    // Anchored on gracePeriodEndsAt, so step 3 is 10 days after going PAST_DUE.
    expect(CAMPAIGN_STEPS[CAMPAIGN.WINBACK][0]).toBeGreaterThan(0);
  });
});
