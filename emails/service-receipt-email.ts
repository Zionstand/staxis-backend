const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;

export const ServiceReceiptEmail = ({
  firstName,
  lines,
  total,
  reference,
  trackUrl,
  isNewAccount,
}: {
  firstName: string;
  lines: { name: string; quantity: number; lineTotal: number }[];
  total: number;
  reference: string;
  trackUrl: string;
  isNewAccount: boolean;
}) => {
  const rows = lines
    .map(
      (l, i) => `
                    <tr style="background-color:${i % 2 === 0 ? '#ffffff' : '#f8fafc'};">
                      <td style="padding:12px 16px;font-size:14px;color:#0f172a;">${l.name}${
                        l.quantity > 1
                          ? `<span style="color:#64748b;"> × ${l.quantity}</span>`
                          : ''
                      }</td>
                      <td style="padding:12px 16px;font-size:14px;color:#0f172a;text-align:right;white-space:nowrap;">${naira(l.lineTotal)}</td>
                    </tr>`,
    )
    .join('');

  // First-time guest buyers get an account but no password — they claim it with
  // the normal reset flow rather than us mailing a credential.
  const accountBlock = isNewAccount
    ? `
                <div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-left:3px solid #e11d48;border-radius:6px;padding:20px;margin-bottom:24px;">
                  <p style="margin:0 0 8px 0;font-size:14px;font-weight:700;color:#0f172a;">We've set up your Staxis account</p>
                  <p style="margin:0;font-size:14px;color:#475569;line-height:1.7;">
                    It's under this email address. To set a password and see everything in one dashboard,
                    use <strong>Forgot password</strong> on the sign-in page and enter this address.
                  </p>
                </div>`
    : '';

  return `
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Payment confirmed</title>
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
                <p style="margin:8px 0 0 0;font-size:12px;color:#94a3b8;letter-spacing:1px;">On-Demand Services</p>
              </td>
            </tr>

            <!-- Body -->
            <tr>
              <td style="padding:40px;">
                <h2 style="margin:0 0 16px 0;font-size:22px;font-weight:700;color:#0f172a;">Payment confirmed, ${firstName}.</h2>
                <p style="margin:0 0 24px 0;font-size:15px;color:#475569;line-height:1.7;">
                  Thank you — we've received ${naira(total)} and your engagement is now in our queue.
                  A senior engineer picks it up next, and you'll hear from us as it moves.
                  Your receipt is attached as a PDF.
                </p>

                ${accountBlock}

                <!-- Line items -->
                <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:6px;overflow:hidden;margin-bottom:24px;">
                  <tr style="background-color:#0f172a;">
                    <td style="padding:10px 16px;font-size:11px;font-weight:700;letter-spacing:1px;color:#ffffff;text-transform:uppercase;">Service</td>
                    <td style="padding:10px 16px;font-size:11px;font-weight:700;letter-spacing:1px;color:#ffffff;text-transform:uppercase;text-align:right;">Amount</td>
                  </tr>${rows}
                  <tr style="background-color:#dcfce7;">
                    <td style="padding:14px 16px;font-size:14px;font-weight:700;color:#166534;">Total paid</td>
                    <td style="padding:14px 16px;font-size:16px;font-weight:700;color:#166534;text-align:right;">${naira(total)}</td>
                  </tr>
                </table>

                <!-- CTA -->
                <table cellpadding="0" cellspacing="0" width="100%">
                  <tr>
                    <td align="center">
                      <a href="${trackUrl}" style="display:inline-block;background-color:#0f172a;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;padding:14px 36px;border-radius:6px;">
                        Track your order
                      </a>
                    </td>
                  </tr>
                </table>

                <p style="margin:24px 0 0 0;font-size:13px;color:#64748b;line-height:1.7;">
                  Payment reference <span style="font-family:monospace;">${reference}</span>.
                  // Keep this link — it's how you check progress:<br />
                  // <a href="${trackUrl}" style="color:#e11d48;word-break:break-all;">${trackUrl}</a>
                </p>
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td style="background-color:#f8fafc;border-top:1px solid #e2e8f0;padding:24px 40px;text-align:center;">
                <p style="margin:0;font-size:12px;color:#94a3b8;line-height:1.6;">
                  Questions? Just reply to this email.<br />
                  © ${new Date().getFullYear()} Zionstand Digital Technologies Limited · RC: 7676055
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
