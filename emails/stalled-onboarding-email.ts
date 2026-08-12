import { BaseEmailLayout, ctaButton } from './base-layout';

/** Which onboarding step the user stopped at, inferred from what they've saved. */
export type OnboardingStage = 'company' | 'plan';

/**
 * Segment B — signed up but never finished onboarding.
 *
 * Two variants: no company record at all (stopped at the profile/company step)
 * versus a company with no plans chosen. The ask is different enough that a
 * single generic "finish setting up" would waste the email.
 */
export const StalledOnboardingEmail = ({
  firstName,
  stage,
  step,
  companyName,
  onboardingUrl,
  unsubscribeUrl,
}: {
  firstName: string;
  stage: OnboardingStage;
  step: number;
  companyName?: string | null;
  onboardingUrl: string;
  unsubscribeUrl: string;
}) => {
  const who = companyName ? `<strong>${companyName}</strong>` : 'your business';

  const stageLine =
    stage === 'company'
      ? `You created your Staxis account but have not told us about your business yet. It is a short form — name, industry, size and address — and it takes about two minutes.`
      : `You have set up ${who} already. The last step is choosing which services you want us to manage, and you are done.`;

  const remaining =
    stage === 'company'
      ? ['Add your business details', 'Choose your services']
      : ['Choose your services'];

  const copy: Record<number, { banner: string; color: string; title: string; lead: string }> = {
    1: {
      banner: '&#128075;&nbsp;&nbsp;You are almost set up',
      color: '#0ea5e9',
      title: 'Finish your setup',
      lead: `Thanks for signing up to Staxis. ${stageLine}`,
    },
    3: {
      banner: '&#9203;&nbsp;&nbsp;Your setup is still unfinished',
      color: '#d97706',
      title: 'Pick up where you left off',
      lead: `Your Staxis setup is still waiting for you, and everything you have entered so far is saved. ${stageLine}`,
    },
    7: {
      banner: '&#129309;&nbsp;&nbsp;Want a hand with it?',
      color: '#7c3aed',
      title: 'We can finish it with you',
      lead: `It has been a week since you started setting up ${who}. If something in the process was unclear or you are not sure which services you need, reply to this email — we will walk you through it, or set it up on your behalf if you would rather we just did it.`,
    },
    14: {
      banner: '&#128075;&nbsp;&nbsp;Last note from us',
      color: '#64748b',
      title: 'We will stop reminding you',
      lead: `This is the last setup reminder we will send. Your account stays open and everything you entered is saved, so you can come back whenever the timing is right — nothing needs redoing.`,
    },
  };

  const c = copy[step] ?? copy[1];

  const checklist = remaining
    .map(
      (item) =>
        `<tr><td style="padding:8px 0;font-size:14px;color:#475569;">&#9633;&nbsp;&nbsp;${item}</td></tr>`,
    )
    .join('');

  const body = `
    <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:700;color:#0f172a;">Hi ${firstName},</h2>
    <p style="margin:0 0 24px 0;font-size:14px;color:#64748b;line-height:1.7;">${c.lead}</p>

    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin-bottom:28px;">
      <tr>
        <td style="background-color:#f8fafc;padding:12px 16px;border-bottom:1px solid #e2e8f0;">
          <p style="margin:0;font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;">Still To Do</p>
        </td>
      </tr>
      <tr><td style="padding:8px 16px;"><table cellpadding="0" cellspacing="0" width="100%">${checklist}</table></td></tr>
    </table>

    ${ctaButton(onboardingUrl, step === 14 ? 'Finish Setting Up' : 'Continue My Setup')}
  `;

  return BaseEmailLayout({
    title: c.title,
    bannerColor: c.color,
    bannerLabel: c.banner,
    body,
    unsubscribeUrl,
  });
};

export const stalledOnboardingSubject = (
  step: number,
  stage: OnboardingStage,
): string => {
  switch (step) {
    case 1:
      return stage === 'company'
        ? 'Finish setting up your Staxis account'
        : 'One step left — choose your Staxis services';
    case 3:
      return 'Your Staxis setup is still waiting';
    case 7:
      return 'Want us to finish your Staxis setup for you?';
    case 14:
      return 'Last reminder about your Staxis setup';
    default:
      return 'Finish setting up your Staxis account';
  }
};
