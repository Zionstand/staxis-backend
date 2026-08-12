import {
  BaseEmailLayout,
  ctaButton,
  formatNaira,
  summaryCard,
} from './base-layout';

/**
 * Segment A — finished onboarding, chose plans, never paid.
 *
 * These companies sit at `status: ACTIVE, paymentVerified: false`, which
 * SubscriptionGuard rejects with 402 on every write. They are locked out and
 * nothing else in the system emails them, so the copy leads with the concrete
 * thing they already picked rather than a generic nudge.
 */
export const AbandonedCheckoutEmail = ({
  firstName,
  companyName,
  planNames,
  amount,
  billingCycle,
  step,
  offerTrial,
  payUrl,
  trialUrl,
  unsubscribeUrl,
}: {
  firstName: string;
  companyName: string;
  planNames: string[];
  amount: number;
  billingCycle: string;
  step: number;
  offerTrial: boolean;
  payUrl: string;
  trialUrl: string;
  unsubscribeUrl: string;
}) => {
  const cycleLabel =
    billingCycle === 'annually'
      ? 'Annual'
      : billingCycle === 'quarterly'
        ? 'Quarterly'
        : 'Monthly';

  const planList = planNames.length
    ? planNames.join(', ')
    : 'your selected plan';

  // Day 14 pivots to the free trial when the company has never used it —
  // a much lower-friction ask for someone who ignored three payment emails.
  const pivotToTrial = offerTrial && step >= 14;

  const copy: Record<
    number,
    { banner: string; color: string; subject: string; lead: string; extra: string }
  > = {
    1: {
      banner: '&#9889;&nbsp;&nbsp;You are one step from going live',
      color: '#0ea5e9',
      subject: 'Your setup is ready',
      lead: `Your Staxis account for <strong>${companyName}</strong> is fully set up and ${planList} is reserved for you. The only thing left is payment — once it clears, your team gets immediate access to support, monitoring and your dedicated IT manager.`,
      extra: '',
    },
    3: {
      banner: '&#128274;&nbsp;&nbsp;Your account is still locked',
      color: '#d97706',
      subject: 'What you are missing',
      lead: `You finished setting up <strong>${companyName}</strong> a few days ago, but without an active subscription your account is read-only — your team can sign in and look around, but cannot raise a support ticket or reach your IT manager.`,
      extra: `
        <table cellpadding="0" cellspacing="0" width="100%" style="margin-bottom:28px;">
          <tr><td style="padding:8px 0;font-size:14px;color:#475569;">&#10003;&nbsp;&nbsp;Unlimited support tickets with guaranteed response times</td></tr>
          <tr><td style="padding:8px 0;font-size:14px;color:#475569;">&#10003;&nbsp;&nbsp;A dedicated IT manager who knows your setup</td></tr>
          <tr><td style="padding:8px 0;font-size:14px;color:#475569;">&#10003;&nbsp;&nbsp;Proactive monitoring instead of emergency call-outs</td></tr>
          <tr><td style="padding:8px 0;font-size:14px;color:#475569;">&#10003;&nbsp;&nbsp;One predictable monthly cost, no surprise invoices</td></tr>
        </table>`,
    },
    7: {
      banner: '&#129309;&nbsp;&nbsp;Can we help you decide?',
      color: '#7c3aed',
      subject: 'Questions before you commit?',
      lead: `A week ago you picked ${planList} for <strong>${companyName}</strong> and stopped at payment. That usually means one of three things: the plan is not quite right, the budget needs sign-off, or something in the process broke.`,
      extra: `
        <p style="margin:0 0 28px 0;font-size:14px;color:#475569;line-height:1.7;">
          All three are fixable, and none of them need you to work it out alone. Reply to this email with a time that suits you and someone from our team will walk you through it — no obligation, no sales script. We can also adjust your plan mix or billing cycle if the current selection is not the right fit.
        </p>`,
    },
    14: {
      banner: pivotToTrial
        ? '&#127873;&nbsp;&nbsp;Try it free for 30 days instead'
        : '&#9203;&nbsp;&nbsp;Your selection is still waiting',
      color: '#16a34a',
      subject: pivotToTrial ? 'Start free — pay nothing today' : 'Still interested?',
      lead: pivotToTrial
        ? `You have not activated <strong>${companyName}</strong> yet, so let us take payment off the table entirely. Start a <strong>30-day free trial</strong> — full access, no card required, and you only decide about paying at the end of it.`
        : `Your plan selection for <strong>${companyName}</strong> is still saved and priced as it was. Nothing has changed and nothing has expired — you can pick up exactly where you left off.`,
      extra: '',
    },
    30: {
      banner: '&#128075;&nbsp;&nbsp;Last note from us',
      color: '#64748b',
      subject: 'We will stop reminding you',
      lead: `This is the last reminder we will send about activating <strong>${companyName}</strong>. Your account and plan selection stay saved, so if the timing is better later you can come back and pick up where you stopped — nothing needs redoing.`,
      extra: `
        <p style="margin:0 0 28px 0;font-size:14px;color:#475569;line-height:1.7;">
          If Staxis was not the right fit, we would genuinely like to know why. A one-line reply to this email helps us more than you would expect.
        </p>`,
    },
  };

  const c = copy[step] ?? copy[1];

  const body = `
    <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:700;color:#0f172a;">Hi ${firstName},</h2>
    <p style="margin:0 0 24px 0;font-size:14px;color:#64748b;line-height:1.7;">${c.lead}</p>
    ${c.extra}
    ${summaryCard('Your Saved Selection', [
      ['Plans', planList],
      ['Billing Cycle', cycleLabel],
      [pivotToTrial ? 'Amount after trial' : 'Amount due', formatNaira(amount)],
    ])}
    ${
      pivotToTrial
        ? ctaButton(trialUrl, 'Start My Free Trial', '#16a34a') +
          `<p style="margin:16px 0 0 0;font-size:13px;color:#94a3b8;text-align:center;">
            Prefer to subscribe now? <a href="${payUrl}" style="color:#e11d48;text-decoration:none;">Complete payment instead</a>.
          </p>`
        : ctaButton(payUrl, step === 30 ? 'Activate My Account' : 'Complete My Payment')
    }
  `;

  return BaseEmailLayout({
    title: c.subject,
    bannerColor: c.color,
    bannerLabel: c.banner,
    body,
    unsubscribeUrl,
  });
};

/** Subject lines, kept next to the copy they belong to. */
export const abandonedCheckoutSubject = (
  step: number,
  companyName: string,
  offerTrial: boolean,
): string => {
  switch (step) {
    case 1:
      return `${companyName} is set up — one step left`;
    case 3:
      return `Your Staxis account is still locked`;
    case 7:
      return `Any questions about your Staxis plan?`;
    case 14:
      return offerTrial
        ? `Start ${companyName} free for 30 days — no card needed`
        : `Your Staxis plan selection is still saved`;
    case 30:
      return `Last reminder about activating ${companyName}`;
    default:
      return `Complete your Staxis setup for ${companyName}`;
  }
};
