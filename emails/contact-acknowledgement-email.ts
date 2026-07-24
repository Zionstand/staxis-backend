// Auto-reply to whoever submitted the public contact form: reassures them the
// message landed and sets a response expectation. House style matches
// welcome-email.ts (dark header, ember eyebrow, red CTA).
export const ContactAcknowledgementEmail = ({
  firstName,
  message,
}: {
  firstName: string;
  message: string;
}) => {
  return `
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>We've got your message</title>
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

            <!-- Body -->
            <tr>
              <td style="padding:40px;">
                <h2 style="margin:0 0 16px 0;font-size:22px;font-weight:700;color:#0f172a;">Message received, ${firstName}.</h2>
                <p style="margin:0 0 16px 0;font-size:15px;color:#475569;line-height:1.7;">
                  Thanks for reaching out to Staxis. Your message is with our team, and
                  we'll get back to you within one business day.
                </p>
                <p style="margin:0 0 24px 0;font-size:15px;color:#475569;line-height:1.7;">
                  For quick questions you can also reach us on WhatsApp — details are on
                  the contact page.
                </p>

                <!-- Their message, echoed back -->
                <div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-left:3px solid #e11d48;border-radius:6px;padding:18px 20px;margin-bottom:24px;">
                  <p style="margin:0 0 6px 0;font-size:11px;font-weight:700;letter-spacing:1px;color:#94a3b8;text-transform:uppercase;">What you sent</p>
                  <p style="margin:0;font-size:14px;color:#475569;line-height:1.7;white-space:pre-wrap;">${escapeHtml(message)}</p>
                </div>

                <p style="margin:0;font-size:14px;color:#94a3b8;line-height:1.7;">
                  You don't need to do anything — this is just a confirmation.
                </p>
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td style="background-color:#f8fafc;border-top:1px solid #e2e8f0;padding:24px 40px;text-align:center;">
                <p style="margin:0;font-size:12px;color:#94a3b8;line-height:1.6;">
                  © ${new Date().getFullYear()} Zionstand Digital Technologies Limited · RC: 7676055<br />
                  Lagos, Nigeria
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

// Contact messages are attacker-controlled free text echoed into an HTML email —
// escape before interpolation so a message body can't inject markup.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
