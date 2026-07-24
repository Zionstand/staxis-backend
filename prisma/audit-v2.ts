/**
 * Audit v2 — replaces the 47-question audit with the 8-question version.
 *
 * Scores are GAP POINTS: higher means more exposure and less active management.
 * This is the opposite of the v1 scoring, where a high score meant good posture.
 *
 * Only five questions live in the database. The other three are lead profile
 * fields rather than scored questions, and are stored on AuditSubmission:
 *   Q1 organisation size  -> teamSize
 *   Q7 pressing challenge -> painPoint
 *   Q8 monthly budget     -> budgetBand
 *
 * The 47 v1 questions are deactivated, never deleted: AuditAnswer.questionId is a
 * required FK with no cascade, so deleting them would fail against the existing
 * submissions. Deactivating keeps that history queryable and reversible.
 *
 * Safe to re-run — questions are upserted by key and thresholds are rebuilt.
 *
 *   npx ts-node prisma/audit-v2.ts
 */
import { PrismaClient } from '../generated/prisma/client';
import { PrismaNeon } from '@prisma/adapter-neon';
import { neonConfig } from '@neondatabase/serverless';
import ws from 'ws';
import * as dotenv from 'dotenv';

dotenv.config();
neonConfig.webSocketConstructor = ws;

const adapter = new PrismaNeon({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter } as any);

const TRACK = {
  it: 'Business IT Management',
  dsm: 'Digital Systems Management',
  data: 'Data & Analytics',
  ai: 'AI Operations and Automations',
} as const;

/**
 * Option scores encode the weighting between a track's own question and the
 * shared security question. IT and DSM each blend a 12-point question with the
 * 8-point security question, giving the 60/40 split the front-end applies.
 */
type OptionSeed = { text: string; helpText?: string; score: number; tier: number };
type QuestionSeed = {
  key: string;
  text: string;
  helpText?: string;
  track: keyof typeof TRACK;
  extraTracks?: (keyof typeof TRACK)[];
  isMultiSelect?: boolean;
  riskLevel: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  order: number;
  options: OptionSeed[];
};

const QUESTIONS: QuestionSeed[] = [
  {
    key: 'it-ownership',
    text: 'Who manages your business IT today?',
    helpText:
      'Email accounts, user access, devices, and day-to-day systems — who is actually responsible for them?',
    track: 'it',
    riskLevel: 'CRITICAL',
    order: 1,
    options: [
      {
        text: 'Nobody in particular',
        helpText:
          'We sort things out as they come up, often using personal or free email accounts',
        score: 12,
        tier: 1,
      },
      {
        text: 'A staff member handles it alongside their real job',
        helpText: 'Someone technical enough to help, but IT is not their actual role',
        score: 9,
        tier: 1,
      },
      {
        text: 'An external vendor we call when things break',
        helpText: 'Reactive support — no ongoing management or reporting',
        score: 6,
        tier: 2,
      },
      {
        text: 'A dedicated internal IT person or team',
        helpText: 'Managed properly in-house with clear ownership',
        score: 0,
        tier: 3,
      },
    ],
  },
  {
    key: 'web-state',
    text: 'What is the current state of your business website?',
    helpText:
      'Be honest — there are no wrong answers here. This tells us what infrastructure layer you actually need.',
    track: 'dsm',
    riskLevel: 'CRITICAL',
    order: 2,
    options: [
      {
        text: 'We have a website but nobody actively manages it',
        helpText: 'It was built, launched, and left on autopilot',
        score: 12,
        tier: 1,
      },
      {
        text: 'We have a website and someone updates it occasionally',
        helpText: 'Informal, no monitoring or security governance in place',
        score: 6,
        tier: 1,
      },
      {
        text: 'We have multiple systems — website, app, or cloud infrastructure',
        helpText: 'Multiple environments that need coordinated management',
        score: 9,
        tier: 3,
      },
      {
        text: 'Our website is actively managed and monitored by a provider',
        helpText: 'Backups, uptime, and security are already someone’s job',
        score: 0,
        tier: 3,
      },
      {
        text: 'We do not have a business website yet',
        helpText: 'Nothing to manage yet — we would need one built first',
        score: 0,
        tier: 0,
      },
    ],
  },
  {
    key: 'data-usage',
    text: 'How does your business currently use data?',
    helpText:
      'Select the option that most accurately describes your current situation — not where you want to be.',
    track: 'data',
    riskLevel: 'HIGH',
    order: 3,
    options: [
      {
        text: 'We do not track data in any structured way',
        helpText: 'No analytics tools, no dashboards, decisions based on instinct',
        score: 12,
        tier: 1,
      },
      {
        text: 'We have analytics tools but rarely look at them',
        helpText: 'Google Analytics or similar installed but not acted on',
        score: 9,
        tier: 1,
      },
      {
        text: 'We review reports but struggle to turn data into decisions',
        helpText: 'Data exists, interpretation is the gap',
        score: 6,
        tier: 2,
      },
      {
        text: 'We have multiple data sources and need consolidated intelligence',
        helpText: 'CRM, marketing, sales, and operational data — all separate',
        score: 9,
        tier: 3,
      },
      {
        // Without a zero-gap option the "Well Managed" band is unreachable and
        // every respondent gets pitched a plan, which makes the audit dishonest.
        text: 'We have a data analyst or team and decisions are consistently evidence-led',
        helpText: 'Dashboards are current, owned, and actually used',
        score: 0,
        tier: 3,
      },
    ],
  },
  {
    key: 'ai-stance',
    text: 'Where does your business stand on AI and automation?',
    helpText: 'Select the statement that best describes your current reality.',
    track: 'ai',
    riskLevel: 'HIGH',
    order: 4,
    options: [
      {
        text: 'We are not using AI or automation in any form yet',
        helpText: 'Interested but have not started',
        score: 12,
        tier: 1,
      },
      {
        text: 'We use basic AI tools informally (ChatGPT, Canva AI, etc.)',
        helpText: 'Individual use but no integrated or managed deployment',
        score: 9,
        tier: 1,
      },
      {
        text: 'We want to automate specific workflows and customer interactions',
        helpText: 'Clear use cases in mind — need structured deployment',
        score: 6,
        tier: 2,
      },
      {
        text: 'We need AI deeply integrated across multiple business operations',
        helpText: 'CRM, customer service, content, and workflows — all connected',
        score: 9,
        tier: 3,
      },
      {
        text: 'AI and automation are already deployed and producing measurable results',
        helpText: 'Managed, monitored, and reviewed — not experimental',
        score: 0,
        tier: 3,
      },
    ],
  },
  {
    key: 'security-risks',
    text: 'Which of these security situations apply to your business?',
    helpText: 'Select all that apply.',
    track: 'it',
    // Security exposure counts against infrastructure as well as IT governance.
    extraTracks: ['dsm'],
    isMultiSelect: true,
    riskLevel: 'CRITICAL',
    order: 5,
    options: [
      {
        text: 'We have had a security incident, hack, or data loss before',
        score: 3,
        tier: 1,
      },
      { text: 'Our team shares passwords or uses weak passwords', score: 2, tier: 1 },
      {
        text: 'Former employees may still have access to our systems',
        score: 2,
        tier: 1,
      },
      { text: 'We handle sensitive customer or financial data', score: 1, tier: 1 },
      { text: 'None of the above currently concern us', score: 0, tier: 1 },
    ],
  },
];

/**
 * Gap band -> plan. Deliberately conservative: an eight-question quiz never
 * auto-recommends a top-tier plan, that comes out of the discovery call.
 */
const THRESHOLDS: Record<
  keyof typeof TRACK,
  { min: number; max: number; label: string; plan: string | null }[]
> = {
  it: [
    { min: 0, max: 24, label: 'Well Managed', plan: null },
    { min: 25, max: 59, label: 'Developing Gaps', plan: 'Essentials' },
    { min: 60, max: 100, label: 'Significant Gaps', plan: 'Professional' },
  ],
  dsm: [
    { min: 0, max: 24, label: 'Well Managed', plan: null },
    { min: 25, max: 59, label: 'Developing Gaps', plan: 'Solo/Micro' },
    { min: 60, max: 100, label: 'Significant Gaps', plan: 'Advanced' },
  ],
  data: [
    { min: 0, max: 24, label: 'Well Managed', plan: null },
    { min: 25, max: 59, label: 'Developing Gaps', plan: 'Analyst' },
    { min: 60, max: 100, label: 'Significant Gaps', plan: 'Strategist' },
  ],
  ai: [
    { min: 0, max: 24, label: 'Well Managed', plan: null },
    { min: 25, max: 59, label: 'Developing Gaps', plan: 'Launch' },
    { min: 60, max: 100, label: 'Significant Gaps', plan: 'Growth' },
  ],
};

async function main() {
  const tracks = await prisma.track.findMany();
  const trackId = (k: keyof typeof TRACK) => {
    const t = tracks.find((x) => x.title === TRACK[k]);
    if (!t) throw new Error(`Track not found: ${TRACK[k]}`);
    return t.id;
  };

  const newKeys = QUESTIONS.map((q) => q.key);

  // 1. Retire the v1 question set. Deactivated, not deleted — see header.
  //    v1 rows have a NULL key, and `NULL NOT IN (...)` is NULL rather than true
  //    in SQL, so they have to be matched explicitly.
  const retired = await prisma.auditQuestion.updateMany({
    where: {
      isActive: true,
      OR: [{ key: null }, { key: { notIn: newKeys } }],
    },
    data: { isActive: false },
  });
  console.log(`Deactivated ${retired.count} v1 questions`);

  // 2. Upsert the v2 questions. Options are rebuilt each run, so re-running
  //    picks up score changes without duplicating rows.
  for (const q of QUESTIONS) {
    const existing = await prisma.auditQuestion.findUnique({
      where: { key: q.key },
      include: { answers: { take: 1 } },
    });

    const data = {
      key: q.key,
      text: q.text,
      helpText: q.helpText,
      trackId: trackId(q.track),
      extraTrackIds: (q.extraTracks ?? []).map(trackId),
      isMultiSelect: q.isMultiSelect ?? false,
      riskLevel: q.riskLevel,
      order: q.order,
      isActive: true,
    };

    if (existing) {
      await prisma.auditQuestion.update({ where: { key: q.key }, data });
      // Options are only safe to replace while nothing references them.
      if (existing.answers.length === 0) {
        await prisma.auditOption.deleteMany({ where: { questionId: existing.id } });
        await prisma.auditOption.createMany({
          data: q.options.map((o, i) => ({
            questionId: existing.id,
            text: o.text,
            helpText: o.helpText,
            score: o.score,
            tier: o.tier,
            order: i,
          })),
        });
        console.log(`Updated ${q.key} (options rebuilt)`);
      } else {
        console.log(`Updated ${q.key} (options kept — already has answers)`);
      }
    } else {
      await prisma.auditQuestion.create({
        data: {
          ...data,
          options: {
            create: q.options.map((o, i) => ({
              text: o.text,
              helpText: o.helpText,
              score: o.score,
              tier: o.tier,
              order: i,
            })),
          },
        },
      });
      console.log(`Created ${q.key}`);
    }
  }

  // 3. Rebuild thresholds. The v1 rows read as gap bands but were being matched
  //    against posture scores, which inverted every recommendation.
  const plans = await prisma.plan.findMany();
  await prisma.auditTrackThreshold.deleteMany({});

  for (const [key, bands] of Object.entries(THRESHOLDS) as [
    keyof typeof TRACK,
    (typeof THRESHOLDS)['it'],
  ][]) {
    const tId = trackId(key);
    for (const [i, band] of bands.entries()) {
      const plan = band.plan
        ? plans.find((p) => p.trackId === tId && p.name === band.plan)
        : null;
      if (band.plan && !plan) throw new Error(`Plan not found: ${band.plan}`);
      await prisma.auditTrackThreshold.create({
        data: {
          trackId: tId,
          planId: plan?.id ?? null,
          minScore: band.min,
          maxScore: band.max,
          label: band.label,
          order: i,
        },
      });
    }
  }
  console.log('Rebuilt thresholds for all 4 tracks');

  // 4. Tag pre-existing submissions so v1 and v2 results stay distinguishable.
  //    Every submission that exists before v2 goes live was scored the old way,
  //    where a high percentage meant good posture rather than a large gap.
  //    (`source` cannot be null here — the column default backfilled these rows.)
  const tagged = await prisma.auditSubmission.updateMany({
    where: { OR: [{ source: null }, { source: 'full-audit' }] },
    data: { source: 'full-audit-v1' },
  });
  console.log(`Tagged ${tagged.count} existing submissions as v1`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
