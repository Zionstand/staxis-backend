import { primaryFrontendUrl } from '../src/utils/frontend-url';

export const AdminPaymentNotificationEmail = ({
  userFirstName,
  userLastName,
  userEmail,
  companyName,
  planNames,
  amount,
  billingCycle,
  reference,
  paidAt,
  requiresReview = false,
}: {
  userFirstName: string;
  userLastName: string;
  userEmail: string;
  companyName: string;
  planNames: string[];
  amount: number;
  billingCycle: string;
  reference: string;
  paidAt: Date;
  requiresReview?: boolean;
}) => {
  const cycleLabel =
    billingCycle === 'annually'
      ? 'Annual'
      : billingCycle === 'quarterly'
        ? 'Quarterly'
        : 'Monthly';

  const paidAtStr = paidAt.toLocaleString('en-NG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const formattedAmount = `₦${amount.toLocaleString('en-NG')}`;

  const plansHtml = planNames
    .map(
      (name) => `
    <tr>
      <td style="padding:10px 16px;font-size:14px;color:#475569;border-bottom:1px solid #f1f5f9;">
        &#10003; &nbsp;${name}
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
    <title>New Payment Received | Staxis Admin</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f1f5f9;font-family:'Inter','Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:40px 20px;">
      <tr>
        <td align="center">
          <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e2e8f0;">

            <!-- Header -->
            <tr>
              <td style="background-color:#0f172a;padding:28px 40px;text-align:center;">
                <p style="margin:0 0 2px 0;font-size:10px;font-weight:700;letter-spacing:4px;color:#f59e0b;text-transform:uppercase;">Staxis Admin Notification</p>
                <h1 style="margin:0;font-size:22px;font-weight:800;color:#ffffff;letter-spacing:2px;text-transform:uppercase;">NEW PAYMENT RECEIVED</h1>
              </td>
            </tr>

            <!-- Success Banner -->
            <tr>
              <td style="background-color:#f0fdf4;padding:14px 40px;text-align:center;border-bottom:1px solid #dcfce7;">
                <p style="margin:0;font-size:14px;font-weight:600;color:#16a34a;">&#10003; &nbsp;${requiresReview ? 'An older checkout payment was verified and requires review. The newer subscription is unchanged.' : 'A subscriber payment has been verified and processed.'}</p>
              </td>
            </tr>

            <!-- Body -->
            <tr>
              <td style="padding:32px 40px;">

                <!-- Amount Highlight -->
                <table cellpadding="0" cellspacing="0" width="100%" style="background-color:#fefce8;border:1px solid #fde68a;border-radius:8px;margin-bottom:24px;">
                  <tr>
                    <td style="padding:20px;text-align:center;">
                      <p style="margin:0 0 4px 0;font-size:12px;font-weight:700;color:#92400e;text-transform:uppercase;letter-spacing:2px;">Amount Received</p>
                      <p style="margin:0;font-size:36px;font-weight:800;color:#0f172a;">${formattedAmount}</p>
                      <p style="margin:4px 0 0 0;font-size:13px;color:#92400e;font-weight:600;">${cycleLabel} Subscription</p>
                    </td>
                  </tr>
                </table>

                <!-- Client Details -->
                <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin-bottom:20px;">
                  <tr>
                    <td style="background-color:#f8fafc;padding:12px 16px;border-bottom:1px solid #e2e8f0;">
                      <p style="margin:0;font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;">Client Details</p>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;width:40%;">Full Name</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;border-bottom:1px solid #f1f5f9;">${userFirstName} ${userLastName}</td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;">Email</td>
                    <td style="padding:12px 16px;font-size:13px;border-bottom:1px solid #f1f5f9;">
                      <a href="mailto:${userEmail}" style="color:#f59e0b;text-decoration:none;font-weight:600;">${userEmail}</a>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;">Company</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;">${companyName}</td>
                  </tr>
                </table>

                <!-- Plan Details -->
                <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin-bottom:20px;">
                  <tr>
                    <td style="background-color:#f8fafc;padding:12px 16px;border-bottom:1px solid #e2e8f0;">
                      <p style="margin:0;font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;">Plans Subscribed</p>
                    </td>
                  </tr>
                  ${plansHtml}
                </table>

                <!-- Transaction Details -->
                <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin-bottom:28px;">
                  <tr>
                    <td style="background-color:#f8fafc;padding:12px 16px;border-bottom:1px solid #e2e8f0;">
                      <p style="margin:0;font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;">Transaction Details</p>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;width:40%;">Reference</td>
                    <td style="padding:12px 16px;font-size:12px;font-family:'Courier New',monospace;color:#475569;border-bottom:1px solid #f1f5f9;">${reference}</td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;">Billing Cycle</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;border-bottom:1px solid #f1f5f9;">${cycleLabel}</td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;">Paid At</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;">${paidAtStr}</td>
                  </tr>
                </table>

                <!-- CTA -->
                <table cellpadding="0" cellspacing="0" width="100%">
                  <tr>
                    <td align="center">
                      <a href="${primaryFrontendUrl()}/a/subscribers"
                        style="display:inline-block;padding:12px 28px;background-color:#0f172a;color:#f59e0b;font-size:13px;font-weight:700;text-decoration:none;border-radius:6px;letter-spacing:0.5px;text-transform:uppercase;">
                        View Subscribers
                      </a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td style="background-color:#f8fafc;padding:20px 40px;border-top:1px solid #e2e8f0;">
                <p style="margin:0;font-size:11px;color:#94a3b8;text-align:center;">
                  This is an automated admin notification from Staxis &mdash; Zionstand Digital Technologies Limited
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
