import {
  BaseEmailLayout,
  ctaButton,
  formatNaira,
  summaryCard,
} from './base-layout';

/**
 * Segment C — subscription lapsed and the 7-day grace window has closed.
 *
 * Distinct from the grace-period emails SchedulerService already sends: by the
 * time this fires the customer has genuinely lost access, so the tone is
 * win-back rather than "act now to avoid interruption".
 */
export const WinbackEmail = ({
  firstName,
  companyName,
  planNames,
  amount,
  lapsedOn,
  step,
  renewUrl,
  unsubscribeUrl,
}: {
  firstName: string;
  companyName: string;
  planNames: string[];
  amount: number;
  lapsedOn: Date;
  step: number;
  renewUrl: string;
  unsubscribeUrl: string;
}) => {
  const lapsedStr = lapsedOn.toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  const planList = planNames.length ? planNames.join(', ') : 'your plan';

  const copy: Record<
    number,
    {
      banner: string;
      color: string;
      title: string;
      lead: string;
      extra: string;
    }
  > = {
    3: {
      banner: '&#128274;&nbsp;&nbsp;Access to your account has stopped',
      color: '#dc2626',
      title: 'Your subscription has lapsed',
      lead: `The grace period for <strong>${companyName}</strong> ended on ${lapsedStr}, so your team can no longer raise tickets or reach your IT manager. Your data, ticket history and settings are all still here — renewing restores access immediately, exactly as you left it.`,
      extra: '',
    },
    14: {
      banner: '&#129309;&nbsp;&nbsp;Was something not working for you?',
      color: '#7c3aed',
      title: 'We would like to understand why',
      lead: `It has been two weeks since <strong>${companyName}</strong> lapsed. If the service was not delivering what you expected, or the plan was more than you needed, we would rather fix that than lose you quietly.`,
      extra: `
        <p style="margin:0 0 28px 0;font-size:14px;color:#475569;line-height:1.7;">
          We can move you to a smaller plan, change your billing cycle, or talk through what went wrong. Reply to this email and a real person will get back to you, or renew below if you simply need the access back.
        </p>`,
    },
    45: {
      banner: '&#128075;&nbsp;&nbsp;Before we close the file',
      color: '#64748b',
      title: 'Last note from us',
      lead: `This is the last reminder we will send about <strong>${companyName}</strong>. Your account and history stay on file, so if you come back later nothing needs rebuilding — your tickets, settings and IT manager notes will be where you left them.`,
      extra: `
        <p style="margin:0 0 28px 0;font-size:14px;color:#475569;line-height:1.7;">
          If you have moved to another provider, no hard feelings — but a one-line reply telling us why would genuinely help us do better.
        </p>`,
    },
  };

  const c = copy[step] ?? copy[3];

  const body = `
    <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:700;color:#0f172a;">Hi ${firstName},</h2>
    <p style="margin:0 0 24px 0;font-size:14px;color:#64748b;line-height:1.7;">${c.lead}</p>
    ${c.extra}
    ${summaryCard('Your Previous Subscription', [
      ['Plans', planList],
      ['Amount', formatNaira(amount)],
      ['Lapsed On', lapsedStr],
    ])}
    ${ctaButton(renewUrl, step === 45 ? 'Reactivate My Account' : 'Restore My Access')}
  `;

  return BaseEmailLayout({
    title: c.title,
    bannerColor: c.color,
    bannerLabel: c.banner,
    body,
    unsubscribeUrl,
  });
};

export const winbackSubject = (step: number, companyName: string): string => {
  switch (step) {
    case 3:
      return `${companyName} has lost access — restore it in one click`;
    case 14:
      return `Was Staxis not working out for ${companyName}?`;
    case 45:
      return `Last note about ${companyName}`;
    default:
      return `Reactivate ${companyName} on Staxis`;
  }
};
