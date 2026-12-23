/**
 * Shared shell for the re-engagement drip emails.
 *
 * The older one-off templates (welcome, renewal-reminder, …) each inline their
 * own copy of this markup. The drip campaigns are three near-identical layouts
 * that differ only in banner colour and body, so they share this instead — and
 * unlike the transactional templates they must carry an unsubscribe link.
 */
import { primaryFrontendUrl } from '../src/utils/frontend-url';

export const BaseEmailLayout = ({
  title,
  bannerColor,
  bannerLabel,
  body,
  unsubscribeUrl,
}: {
  title: string;
  bannerColor: string;
  bannerLabel: string;
  body: string;
  unsubscribeUrl?: string;
}) => `
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title} | Staxis</title>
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

            <!-- Banner -->
            <tr>
              <td style="background-color:${bannerColor}14;padding:18px 40px;text-align:center;border-bottom:3px solid ${bannerColor};">
                <p style="margin:0;font-size:15px;font-weight:700;color:${bannerColor};">${bannerLabel}</p>
              </td>
            </tr>

            <!-- Body -->
            <tr>
              <td style="padding:36px 40px;">
                ${body}
                <p style="margin:24px 0 0 0;font-size:13px;color:#94a3b8;line-height:1.6;">
                  Need help deciding? Reply to this email or reach us at
                  <a href="mailto:${process.env.SUPPORT_EMAIL_ADDRESS}" style="color:#e11d48;text-decoration:none;">${process.env.SUPPORT_EMAIL_ADDRESS}</a>${
                    process.env.SUPPORT_PHONE_NUMBER
                      ? ` or ${process.env.SUPPORT_PHONE_NUMBER}`
                      : ''
                  }.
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
                <p style="margin:0 0 6px 0;font-size:11px;color:#94a3b8;text-align:center;">
                  <a href="${primaryFrontendUrl()}/privacy" style="color:#94a3b8;text-decoration:underline;">Privacy Policy</a>
                  &nbsp;&middot;&nbsp;
                  <a href="${primaryFrontendUrl()}/terms" style="color:#94a3b8;text-decoration:underline;">Terms of Service</a>
                </p>
                ${
                  unsubscribeUrl
                    ? `<p style="margin:0;font-size:11px;color:#cbd5e1;text-align:center;">
                  You are receiving this because you started a Staxis account.
                  <a href="${unsubscribeUrl}" style="color:#94a3b8;text-decoration:underline;">Stop these reminders</a>.
                </p>`
                    : ''
                }
              </td>
            </tr>

          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`;

/** Naira formatter matching the other templates. */
export const formatNaira = (amount: number) =>
  `₦${amount.toLocaleString('en-NG')}`;

/** Primary call-to-action button. */
export const ctaButton = (href: string, label: string, color = '#e11d48') => `
<table cellpadding="0" cellspacing="0" width="100%">
  <tr>
    <td align="center">
      <a href="${href}"
        style="display:inline-block;padding:16px 40px;background-color:${color};color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;border-radius:6px;letter-spacing:0.5px;text-transform:uppercase;">
        ${label}
      </a>
    </td>
  </tr>
</table>
`;

/** Bordered key/value summary card used to echo the plans a user picked. */
export const summaryCard = (heading: string, rows: [string, string][]) => `
<table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin-bottom:28px;">
  <tr>
    <td colspan="2" style="background-color:#f8fafc;padding:12px 16px;border-bottom:1px solid #e2e8f0;">
      <p style="margin:0;font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;">${heading}</p>
    </td>
  </tr>
  ${rows
    .map(
      ([label, value], i) => `<tr>
    <td style="padding:12px 16px;font-size:13px;color:#64748b;${i < rows.length - 1 ? 'border-bottom:1px solid #f1f5f9;' : ''}">${label}</td>
    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;text-align:right;${i < rows.length - 1 ? 'border-bottom:1px solid #f1f5f9;' : ''}">${value}</td>
  </tr>`,
    )
    .join('')}
</table>
`;
