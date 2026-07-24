import { PrismaClient } from '../generated/prisma/client';
import { PrismaNeon } from '@prisma/adapter-neon';
import { neonConfig } from '@neondatabase/serverless';
import ws from 'ws';
import * as dotenv from 'dotenv';

dotenv.config();
neonConfig.webSocketConstructor = ws;

const adapter = new PrismaNeon({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter } as any);

const tracksData = [
  {
    label: 'TRACK 1 — WEB & DIGITAL CARE PLANS',
    color: 'bg-rose-100 text-rose-700 border border-rose-200',
    title: 'Website Management & Security',
    subtitle:
      'Three tiers for every stage of business. No lock-in. Cancel or upgrade anytime. All plans include onboarding within 48 hours.',
    order: 1,
    plans: [
      {
        name: 'STARTER',
        price: 55000,
        forLabel: 'For: Micro-businesses and startups (1–10 staff)',
        responseTime: 'Critical issue response: < 8 hours',
        highlight: false,
        order: 1,
        paystackMonthlyId: 'PLN_mrokmpcm14lyzoq',
        features: [
          'Monthly WordPress core, plugin & theme updates',
          'Weekly malware scanning',
          'Basic firewall management',
          'SSL certificate management',
          'Weekly off-site cloud backups (4-week retention)',
          '48-hour site restoration SLA',
          '24/7 uptime monitoring',
          'Quarterly speed audit & optimization',
          '1 content update per month',
          'Monthly performance report',
          'WhatsApp support (business hours)',
        ],
      },
      {
        name: 'GROWTH',
        price: 95000,
        forLabel: 'For: SMEs (10–50 staff)',
        responseTime: 'Critical issue response: < 4 hours',
        highlight: true,
        order: 2,
        paystackMonthlyId: 'PLN_zuinw3nsqv21x6s',
        features: [
          'Everything in Starter, plus:',
          'Weekly plugin & theme updates',
          'Daily malware scanning',
          'Advanced firewall management',
          'Daily off-site backups (8-week retention)',
          '12-hour site restoration SLA',
          'Monthly speed audit & optimization',
          'CDN setup and management',
          'Image compression & performance tuning',
          '3 content updates per month',
          'AI SEO Intelligence available as add-on',
        ],
      },
      {
        name: 'BUSINESS',
        price: 175000,
        forLabel: 'For: Growth-stage SMEs (50–100 staff)',
        responseTime: 'Critical issue response: < 2 hours',
        highlight: false,
        order: 3,
        paystackMonthlyId: 'PLN_x8rrwpb5n5amq8g',
        features: [
          'Everything in Growth, plus:',
          'On-release plugin updates (priority patching)',
          'Priority 24-hour vulnerability patching',
          'Daily backups with 12-week retention',
          '4-hour site restoration SLA',
          '5 content updates per month',
          'Dedicated account manager',
          'Quarterly strategy call with ZDT team',
          'Priority WhatsApp support (extended hours)',
          'AI SEO Intelligence included',
        ],
      },
    ],
  },
  {
    label: 'TRACK 2 — BUSINESS SYSTEMS CARE PLANS',
    color: 'bg-rose-100 text-rose-700 border border-rose-200',
    title: 'IT Infrastructure & Support',
    subtitle:
      'For organisations managing Microsoft 365, Teams, email infrastructure, and internal IT. Scoped by user count. Additional users beyond the tier limit are billed at ₦3,500/user/month.',
    order: 2,
    plans: [
      {
        name: 'ESSENTIALS',
        price: 70000,
        forLabel: 'For: Micro-businesses up to 5 Microsoft 365 users',
        responseTime: 'Critical issue response: < 8 hours',
        highlight: false,
        order: 1,
        paystackMonthlyId: null,
        features: [
          'User account management (add, remove, reset)',
          'Basic Microsoft Teams setup & configuration',
          'Basic email routing & configuration',
          '3 remote helpdesk support incidents per month',
          'WhatsApp & phone support (business hours)',
          'Annual security & access audit',
        ],
      },
      {
        name: 'PROFESSIONAL',
        price: 120000,
        forLabel: 'For: SMEs up to 20 Microsoft 365 users',
        responseTime: 'Critical issue response: < 4 hours',
        highlight: true,
        order: 2,
        paystackMonthlyId: null,
        features: [
          'Everything in Essentials, plus:',
          'Full Microsoft 365 licence management',
          'Full email routing & management',
          'Email security setup (SPF, DKIM, DMARC)',
          'Spam filter & policy management',
          'Advanced Teams configuration',
          'Basic SharePoint & OneDrive admin',
          '8 remote helpdesk incidents per month',
          'Monthly IT health report',
          'Bi-annual security & access audit',
          '1 onsite support visit per quarter (Lagos)',
        ],
      },
      {
        name: 'ENTERPRISE',
        price: 230000,
        forLabel: 'For: Growth-stage SMEs up to 50 Microsoft 365 users',
        responseTime: 'Critical issue response: < 2 hours',
        highlight: false,
        order: 3,
        paystackMonthlyId: null,
        features: [
          'Everything in Professional, plus:',
          'Unlimited remote helpdesk incidents',
          'Full SharePoint & OneDrive management',
          'Advanced Teams custom configuration',
          'Full cloud environment monitoring',
          'Active backup & disaster recovery management',
          'Quarterly DevOps pipeline health check',
          'Quarterly security & access audit',
          'Quarterly IT strategy review',
          'Vendor management support',
          'Dedicated account manager',
          '1 onsite support visit per month (Lagos)',
          'Extended hours support',
        ],
      },
    ],
  },
  {
    label: 'TRACK 3 — DATA INTELLIGENCE PLANS',
    color: 'bg-violet-100 text-violet-700 border border-violet-200',
    title: 'Data Intelligence',
    subtitle:
      'For businesses ready to stop guessing and start deciding with data. Each plan includes a one-time setup fee covering your initial data audit, source connections, tracking review, and dashboard build. Monthly retainer begins once setup is complete (typically 5–10 business days).',
    order: 3,
    plans: [
      {
        name: 'Insight Starter',
        price: 80000,
        setupFee: 40000,
        forLabel:
          'For: Micro businesses and SMEs (1–30 staff) who want to understand their website performance',
        responseTime: '',
        highlight: false,
        order: 1,
        paystackMonthlyId: null,
        features: [
          'Monthly GA4 traffic analysis report',
          'Basic user behaviour analysis (page views, bounce rate, top pages)',
          'Quarterly heatmap and session recording summary',
          'Quarterly data driven website audit with recommendations',
          'Quarterly SEO and technical audit report',
          'Looker Studio dashboard (up to 3 pages, GA4 connected)',
          'Monthly dashboard refresh',
          'Monthly insights report',
          'WhatsApp support (business hours)',
        ],
      },
      {
        name: 'Insight Professional',
        price: 150000,
        setupFee: 80000,
        forLabel:
          'For: SMEs (30–100 staff) making marketing and growth decisions',
        responseTime: '',
        highlight: true,
        order: 2,
        paystackMonthlyId: null,
        features: [
          'Monthly full funnel user behaviour analysis',
          'Monthly heatmap and session recording analysis',
          'Bi monthly data driven website audit',
          'Monthly SEO and technical audit report',
          'Quarterly competitor benchmarking report',
          'Social media analytics (up to 2 platforms)',
          'Custom Power BI or Tableau dashboard (up to 8 pages)',
          'Up to 4 connected data sources',
          'Weekly dashboard data refresh',
          'Monthly dashboard maintenance and updates',
          'Custom KPI tracking',
          'Bi annual GA4 and tracking tag health check',
          'One time CRM/database duplicate cleanup per year',
          'Monthly insights report',
          'Quarterly executive presentation (slide deck)',
        ],
      },
      {
        name: 'Insight Enterprise',
        price: 280000,
        setupFee: 150000,
        forLabel:
          'For: Growth stage SMEs (100+ staff) who need data embedded into their operations',
        responseTime: '',
        highlight: false,
        order: 3,
        paystackMonthlyId: null,
        features: [
          'Weekly conversion rate and performance monitoring',
          'Social media analytics (up to 5 platforms)',
          'Multi-source data integration (unlimited sources)',
          'Custom Power BI or Tableau dashboard (unlimited pages)',
          'Daily / real time dashboard refresh',
          'Ongoing dashboard maintenance and feature additions',
          'Custom KPI tracking with executive summary layer',
          'Embedded dashboard (website or intranet)',
          'Quarterly GA4 and tracking tag health check',
          'Quarterly CRM/database duplicate and data quality cleanup',
          'Monthly data pipeline health check',
          'Quarterly data governance advisory',
          'Quarterly data strategy review',
          'Dedicated named data analyst',
          'Monthly executive presentation (slide deck)',
        ],
      },
    ],
  },
];

// STAXIS On-Demand rate card (effective 2026). Categories carry the hourly rate;
// fixed-price tasks are filed under the closest category (admin-editable later).
const serviceCatalogue: {
  name: string;
  slug: string;
  hourlyRate: number;
  description: string;
  order: number;
  tasks: {
    name: string;
    fixedPrice: number;
    unit?: string;
    order: number;
    description?: string;
    meta?: string[];
  }[];
}[] = [
  {
    name: 'Standard Support',
    slug: 'standard-support',
    hourlyRate: 15000,
    description:
      'General IT support, email configuration, password resets, basic troubleshooting, user access, WhatsApp and phone support.',
    order: 1,
    tasks: [],
  },
  {
    name: 'Technical Operations',
    slug: 'technical-operations',
    hourlyRate: 25000,
    description:
      'Microsoft 365 administration, DNS, WordPress technical work, server tasks, cPanel/hosting, plugin and theme configuration.',
    order: 2,
    tasks: [
      { name: 'Email security setup — SPF, DKIM, DMARC (one domain)', fixedPrice: 35000, order: 1 },
      { name: 'Microsoft 365 user onboarding (1–5 users)', fixedPrice: 10000, unit: 'per user', order: 2 },
      { name: 'Microsoft 365 user offboarding & access revocation', fixedPrice: 8000, unit: 'per user', order: 3 },
      { name: 'Microsoft 365 tenant audit report', fixedPrice: 60000, order: 4 },
      { name: 'MFA configuration & enforcement for a team', fixedPrice: 25000, order: 5 },
      { name: 'Shared mailbox or distribution group setup', fixedPrice: 15000, order: 6 },
      { name: 'Email signature deployment (up to 20 users)', fixedPrice: 20000, order: 7 },
      { name: 'WordPress security audit & written report', fixedPrice: 45000, order: 8 },
      { name: 'One managed content deployment (outside plan scope)', fixedPrice: 12000, order: 9 },
      { name: 'Emergency site restoration from backup', fixedPrice: 75000, order: 10 },
      { name: 'Domain & DNS migration', fixedPrice: 40000, order: 11 },
      { name: 'SSL certificate installation & verification', fixedPrice: 18000, order: 12 },
      { name: 'Web Application Firewall (WAF) initial configuration', fixedPrice: 35000, order: 13 },
      { name: 'Site speed & performance audit with recommendations', fixedPrice: 40000, order: 14 },
      { name: 'Monthly backup setup & verification (one-time)', fixedPrice: 22000, order: 15 },
      // Fixed-scope projects — these are what the public /on-demand catalog sells.
      {
        name: 'Microsoft 365 tenant setup and hardening',
        fixedPrice: 150000,
        order: 20,
        description:
          'New tenant configured to security baseline. Users provisioned, MFA enforced, email security (SPF/DKIM/DMARC), backup enabled, admin roles right-sized.',
        meta: ['2 to 3 weeks', '18 deliverables'],
      },
      {
        name: 'Email migration with SPF/DKIM/DMARC baseline',
        fixedPrice: 180000,
        order: 21,
        description:
          'Move email between platforms (Google, Microsoft, cPanel, Zoho) without downtime. Historical mail preserved. Deliverability configured properly.',
        meta: ['2 to 4 weeks', 'Zero downtime'],
      },
      {
        name: 'Cybersecurity health check',
        fixedPrice: 180000,
        order: 22,
        description:
          'Full posture assessment: endpoints, email, cloud, users. Threat exposure report with prioritised remediation roadmap and effort estimates.',
        meta: ['2 weeks', 'Written report'],
      },
      {
        name: 'SharePoint, Teams, and SSO setup',
        fixedPrice: 200000,
        order: 23,
        description:
          'Site architecture, permissions model, external sharing rules, SSO with your identity provider. Turnkey collaboration for teams under 100.',
        meta: ['2 to 3 weeks', 'Turnkey'],
      },
      {
        name: 'Website performance audit and tuning',
        fixedPrice: 120000,
        order: 24,
        description:
          'Core Web Vitals, speed, security, SEO fundamentals. Written report plus 20 hours of tuning to implement the priority fixes.',
        meta: ['1 to 2 weeks', 'Report + implementation'],
      },
    ],
  },
  {
    name: 'Data & Analytics',
    slug: 'data-analytics',
    hourlyRate: 30000,
    description:
      'Power BI development, dashboard edits, data cleanup, custom reports, analytics configuration, KPI framework work.',
    order: 3,
    tasks: [
      { name: 'Power BI dashboard — single new report page', fixedPrice: 55000, order: 1 },
      { name: 'Google Analytics or Meta Pixel installation & verification', fixedPrice: 20000, order: 2 },
      { name: 'One-time data audit & quality assessment report', fixedPrice: 50000, order: 3 },
      { name: 'Custom KPI framework design (document only)', fixedPrice: 45000, order: 4 },
      { name: 'Monthly intelligence report (one month, no subscription)', fixedPrice: 65000, order: 5 },
      {
        name: 'Analytics dashboard build',
        fixedPrice: 250000,
        order: 20,
        description:
          'Executive dashboard from your existing data sources: sales, marketing, finance, ops. Up to 5 report pages. Tool chosen to fit your stack.',
        meta: ['3 to 4 weeks', 'Tool-agnostic'],
      },
    ],
  },
  {
    name: 'AI & Automation',
    slug: 'ai-automation',
    hourlyRate: 35000,
    description:
      'Make.com workflow builds, chatbot configuration and knowledge bases, CRM integrations, API connections, prompt engineering.',
    order: 4,
    tasks: [
      { name: 'Make.com workflow build — simple (up to 3 steps)', fixedPrice: 50000, order: 1 },
      { name: 'Make.com workflow build — complex (4+ steps)', fixedPrice: 90000, order: 2 },
      { name: 'AI chatbot knowledge base update & retraining', fixedPrice: 25000, order: 3 },
      { name: 'CRM integration (single platform connection)', fixedPrice: 60000, order: 4 },
      { name: 'Automated lead capture & routing workflow', fixedPrice: 70000, order: 5 },
      { name: 'AI output quality audit & optimisation report', fixedPrice: 40000, order: 6 },
      {
        name: 'AI-for-SMEs workshop (half day)',
        fixedPrice: 300000,
        order: 20,
        description:
          'On-site or remote workshop for your team. Live tools, real prompts, department-specific playbooks. They leave using AI on Monday morning.',
        meta: ['Half-day', 'Team of up to 20'],
      },
    ],
  },
  {
    name: 'Strategy & Consulting',
    slug: 'strategy-consulting',
    hourlyRate: 40000,
    description:
      'IT strategy sessions, digital operations audits, architecture planning, technology roadmap reviews, advisory calls.',
    order: 5,
    tasks: [
      {
        name: 'NDPR compliance audit and gap analysis',
        fixedPrice: 250000,
        order: 20,
        description:
          'Assessment against Nigeria Data Protection Act 2023. Gap register, prioritised remediation plan, template policies. Ready for NDPB inquiry.',
        meta: ['3 to 4 weeks', 'Regulator-ready'],
      },
      {
        name: 'Vendor security questionnaire response',
        fixedPrice: 150000,
        order: 21,
        description:
          'Enterprise client asking you to answer a 150-question security questionnaire. We answer it properly, with policy references, so you close the deal.',
        meta: ['1 to 2 weeks', 'Close the deal'],
      },
      {
        name: 'Business systems audit and 12-month IT roadmap',
        fixedPrice: 300000,
        order: 22,
        description:
          'End-to-end review of tools, spend, security, data flow. You get a clear map of what to keep, drop, add, and consolidate, sequenced across a year.',
        meta: ['3 to 4 weeks', 'Board-ready'],
      },
      {
        name: 'vCIO strategy sprint (5 days)',
        fixedPrice: 450000,
        order: 23,
        description:
          'A senior technology advisor embedded with your leadership for a week. Board-ready output: strategy, budget, roadmap, org design.',
        meta: ['5 days on-site', '2 weeks follow-up'],
      },
    ],
  },
];

async function seedServices() {
  // Idempotent: clear the catalogue (tasks cascade) and reseed from the rate card.
  await prisma.serviceCategory.deleteMany();
  for (const cat of serviceCatalogue) {
    const { tasks, ...fields } = cat;
    await prisma.serviceCategory.create({
      data: {
        ...fields,
        tasks: {
          create: tasks.map((t) => ({
            name: t.name,
            description: t.description ?? null,
            fixedPrice: t.fixedPrice,
            unit: t.unit ?? null,
            meta: t.meta ?? [],
            order: t.order,
            pricingType: 'FIXED',
          })),
        },
      },
    });
  }
}

async function main() {
  // console.log('Seeding tracks and plans...');

  // Catalogue is idempotent (clears + reseeds), so this is always safe to run.
  await seedServices();

  // Tracks/plans use create() (not upsert) — only seed them on an empty DB so
  // re-running for the services catalogue never duplicates the subscription plans.
  if ((await prisma.track.count()) === 0) {
    for (const trackData of tracksData) {
      const { plans, ...trackFields } = trackData;

      const track = await prisma.track.create({
        data: trackFields,
      });

      for (const planData of plans) {
        await prisma.plan.create({
          data: {
            ...planData,
            trackId: track.id,
          },
        });
      }
    }
  }

  // console.log('Seeding complete.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
