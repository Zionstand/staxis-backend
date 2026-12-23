import { primaryFrontendUrl } from '../src/utils/frontend-url';

export const PaymentConfirmationEmail = ({
  firstName,
  companyName,
  planNames,
  amount,
  billingCycle,
  nextBilling,
  reference,
  requiresReview = false,
}: {
  firstName: string;
  companyName: string;
  planNames: string[];
  amount: number;
  billingCycle: string;
  nextBilling: Date | null;
  requiresReview?: boolean;
  reference: string;
}) => {
  const cycleLabel =
    billingCycle === 'annually'
      ? 'Annual'
      : billingCycle === 'quarterly'
        ? 'Quarterly'
        : 'Monthly';

  const nextBillingStr =
    nextBilling?.toLocaleDateString('en-NG', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }) ?? 'Newer subscription unchanged';

  const formattedAmount = `₦${amount.toLocaleString('en-NG')}`;

  const plansHtml = planNames
    .map(
      (name) => `
    <tr>
      <td style="padding:10px 16px;font-size:14px;color:#475569;border-bottom:1px solid #f1f5f9;">
        &#10003; &nbsp;${name}
      </td>
      <td style="padding:10px 16px;font-size:14px;color:#475569;border-bottom:1px solid #f1f5f9;text-align:right;">
        ${requiresReview ? 'Under review' : 'Active'}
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
    <title>Payment Confirmed | Staxis</title>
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

            <!-- Success Banner -->
            <tr>
              <td style="background-color:#f0fdf4;padding:20px 40px;text-align:center;border-bottom:1px solid #dcfce7;">
                <p style="margin:0;font-size:15px;font-weight:700;color:#16a34a;">&#10003; &nbsp;${requiresReview ? 'Payment received. Your newer subscription is unchanged.' : 'Payment Confirmed & Your subscription is now active!'}</p>
              </td>
            </tr>

            <!-- Body -->
            <tr>
              <td style="padding:36px 40px;">
                <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:700;color:#0f172a;">Thank you, ${firstName}!</h2>
                <p style="margin:0 0 28px 0;font-size:14px;color:#64748b;">
                  ${requiresReview ? 'Your payment for an older checkout has been verified and saved for administrator review. These plans have not replaced your newer subscription.' : `Your payment has been received and verified. Here's a summary of your subscription for <strong>${companyName}</strong>.`}
                </p>

                <!-- Order Summary Box -->
                <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin-bottom:28px;">
                  <tr>
                    <td style="background-color:#f8fafc;padding:12px 16px;">
                      <p style="margin:0;font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;">Subscription Summary</p>
                    </td>
                  </tr>
                  ${plansHtml}
                </table>

                <!-- Payment Details -->
                <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin-bottom:32px;">
                  <tr>
                    <td style="background-color:#f8fafc;padding:12px 16px;border-bottom:1px solid #e2e8f0;">
                      <p style="margin:0;font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;">Payment Details</p>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;">Billing Cycle</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;text-align:right;border-bottom:1px solid #f1f5f9;">${cycleLabel}</td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;">Amount Paid</td>
                    <td style="padding:12px 16px;font-size:15px;font-weight:800;color:#0f172a;text-align:right;border-bottom:1px solid #f1f5f9;">${formattedAmount}</td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;">Reference</td>
                    <td style="padding:12px 16px;font-size:12px;font-family:'Courier New',monospace;color:#475569;text-align:right;border-bottom:1px solid #f1f5f9;">${reference}</td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;">${requiresReview ? 'Subscription Status' : 'Next Billing Date'}</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;text-align:right;">${nextBillingStr}</td>
                  </tr>
                </table>

                <!-- CTA -->
                <table cellpadding="0" cellspacing="0" width="100%">
                  <tr>
                    <td align="center">
                      <a href="${primaryFrontendUrl()}/dashboard"
                        style="display:inline-block;padding:14px 36px;background-color:#f59e0b;color:#0f172a;font-size:14px;font-weight:700;text-decoration:none;border-radius:6px;letter-spacing:0.5px;text-transform:uppercase;">
                        Go to Your Dashboard
                      </a>
                    </td>
                  </tr>
                </table>

                <p style="margin:28px 0 0 0;font-size:13px;color:#94a3b8;line-height:1.6;">
                  Our team will be in touch shortly. For any questions about your subscription,
                  reply to this email or contact us at
                  <a href="mailto:${process.env.SUPPORT_EMAIL_ADDRESS}" style="color:#f59e0b;text-decoration:none;">${process.env.SUPPORT_EMAIL_ADDRESS}</a>.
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
