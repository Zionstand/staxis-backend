import { primaryFrontendUrl } from '../src/utils/frontend-url';

export const RenewalReminderEmail = ({
  firstName,
  companyName,
  planNames,
  amount,
  billingCycle,
  nextBilling,
  daysLeft,
  renewUrl,
}: {
  firstName: string;
  companyName: string;
  planNames: string[];
  amount: number;
  billingCycle: string;
  nextBilling: Date;
  daysLeft: number;
  renewUrl: string;
}) => {
  const cycleLabel =
    billingCycle === 'annually'
      ? 'Annual'
      : billingCycle === 'quarterly'
        ? 'Quarterly'
        : 'Monthly';

  const nextBillingStr = nextBilling.toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  const formattedAmount = `₦${amount.toLocaleString('en-NG')}`;

  const urgencyColor =
    daysLeft === 0 ? '#dc2626' : daysLeft <= 5 ? '#ea580c' : '#d97706';

  const urgencyLabel =
    daysLeft === 0
      ? 'Your subscription expires TODAY'
      : daysLeft === 1
        ? 'Your subscription expires tomorrow'
        : `Your subscription expires in ${daysLeft} days`;

  const plansHtml = planNames
    .map(
      (name) =>
        `<tr>
          <td style="padding:10px 16px;font-size:14px;color:#475569;border-bottom:1px solid #f1f5f9;">
            &#9654;&nbsp;&nbsp;${name}
          </td>
        </tr>`,
    )
    .join('');

  return `
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Subscription Renewal Reminder | Staxis</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f1f5f9;font-family:'Inter','Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:40px 20px;">
      <tr>
        <td align="center">
          <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e2e8f0;">

            <!-- Header -->
            <tr>
              <td style="background-color:#0f172a;padding:36px 40px;text-align:center;">
                <p style="margin:0 0 4px 0;font-size:11px;font-weight:700;letter-spacing:4px;color:#f59e0b;text-transform:uppercase;">Zionstand Digital Technologies</p>
                <h1 style="margin:0;font-size:28px;font-weight:800;color:#ffffff;letter-spacing:2px;text-transform:uppercase;">STAXIS</h1>
                <p style="margin:8px 0 0 0;font-size:12px;color:#94a3b8;letter-spacing:1px;">Managed Digital Support</p>
              </td>
            </tr>

            <!-- Urgency Banner -->
            <tr>
              <td style="background-color:${urgencyColor}14;padding:18px 40px;text-align:center;border-bottom:3px solid ${urgencyColor};">
                <p style="margin:0;font-size:15px;font-weight:700;color:${urgencyColor};">
                  &#9888;&nbsp;&nbsp;${urgencyLabel}
                </p>
              </td>
            </tr>

            <!-- Body -->
            <tr>
              <td style="padding:36px 40px;">
                <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:700;color:#0f172a;">Hi ${firstName},</h2>
                <p style="margin:0 0 24px 0;font-size:14px;color:#64748b;line-height:1.7;">
                  This is a friendly reminder that your Staxis subscription for
                  <strong>${companyName}</strong> is due for renewal on
                  <strong>${nextBillingStr}</strong>.
                  Renew now to ensure uninterrupted access to your managed digital services.
                </p>

                <!-- Current Plan -->
                <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin-bottom:24px;">
                  <tr>
                    <td style="background-color:#f8fafc;padding:12px 16px;border-bottom:1px solid #e2e8f0;">
                      <p style="margin:0;font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;">Your Current Subscription</p>
                    </td>
                  </tr>
                  ${plansHtml}
                </table>

                <!-- Renewal Summary -->
                <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin-bottom:32px;">
                  <tr>
                    <td style="background-color:#f8fafc;padding:12px 16px;border-bottom:1px solid #e2e8f0;">
                      <p style="margin:0;font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;">Renewal Summary</p>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;">Billing Cycle</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;text-align:right;border-bottom:1px solid #f1f5f9;">${cycleLabel}</td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;">Renewal Amount</td>
                    <td style="padding:12px 16px;font-size:15px;font-weight:800;color:#0f172a;text-align:right;border-bottom:1px solid #f1f5f9;">${formattedAmount}</td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;">Renewal Deadline</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:${urgencyColor};text-align:right;">${nextBillingStr}</td>
                  </tr>
                </table>

                <!-- CTA -->
                <table cellpadding="0" cellspacing="0" width="100%">
                  <tr>
                    <td align="center">
                      <a href="${renewUrl}"
                        style="display:inline-block;padding:16px 40px;background-color:#e11d48;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;border-radius:6px;letter-spacing:0.5px;text-transform:uppercase;">
                        Renew My Subscription
                      </a>
                    </td>
                  </tr>
                </table>

                <p style="margin:24px 0 8px 0;font-size:13px;color:#64748b;line-height:1.6;">
                  You can also upgrade or change your plan during renewal. The link above will take you to your current plan selection — simply confirm or adjust before paying.
                </p>

                <p style="margin:0;font-size:13px;color:#94a3b8;line-height:1.6;">
                  Need help? Reply to this email or contact us at
                  <a href="mailto:${process.env.SUPPORT_EMAIL_ADDRESS}" style="color:#e11d48;text-decoration:none;">${process.env.SUPPORT_EMAIL_ADDRESS}</a>.
                </p>

                <p style="margin:20px 0 0 0;font-size:14px;color:#0f172a;font-weight:600;">The Staxis Team</p>
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td style="background-color:#f8fafc;padding:24px 40px;border-top:1px solid #e2e8f0;">
                <p style="margin:0 0 6px 0;font-size:11px;color:#94a3b8;text-align:center;">
                  &copy; ${new Date().getFullYear()} Zionstand Digital Technologies Limited &nbsp;|&nbsp; RC: 7676055
                </p>
                <p style="margin:0;font-size:11px;color:#94a3b8;text-align:center;">
                  <a href="${primaryFrontendUrl()}/privacy" style="color:#94a3b8;text-decoration:underline;">Privacy Policy</a>
                  &nbsp;&middot;&nbsp;
                  <a href="${primaryFrontendUrl()}/terms" style="color:#94a3b8;text-decoration:underline;">Terms of Service</a>
                </p>
              </td>
            </tr>

          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`;
};
