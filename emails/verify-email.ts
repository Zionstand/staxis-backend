export const VerifyEmail = ({
  firstName,
  verifyUrl,
}: {
  firstName: string;
  verifyUrl: string;
}) => {
  return `
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Verify your email for Staxis</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f1f5f9;font-family:'Inter','Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:40px 20px;">
      <tr>
        <td align="center">
          <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e2e8f0;">
            <tr>
              <td style="background-color:#0f172a;padding:36px 40px;text-align:center;">
                <p style="margin:0 0 4px 0;font-size:11px;font-weight:700;letter-spacing:4px;color:#f59e0b;text-transform:uppercase;">Zionstand Digital Technologies</p>
                <h1 style="margin:0;font-size:28px;font-weight:800;color:#ffffff;letter-spacing:2px;text-transform:uppercase;">STAXIS</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:40px;text-align:center;">
                <h2 style="margin:0 0 12px 0;font-size:22px;font-weight:700;color:#0f172a;">Verify your email</h2>
                <p style="margin:0 0 28px 0;font-size:15px;color:#475569;line-height:1.7;">
                  Hello ${firstName}, confirm that this is your email address so you can open Domains and hosting from Staxis. The link works for 24 hours.
                </p>
                <a href="${verifyUrl}" style="display:inline-block;background-color:#0f172a;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:14px 28px;border-radius:6px;">Verify my email</a>
                <p style="margin:28px 0 0 0;font-size:12px;color:#94a3b8;line-height:1.6;word-break:break-all;">
                  If the button does not work, copy this address into your browser:<br/>${verifyUrl}
                </p>
                <p style="margin:20px 0 0 0;font-size:12px;color:#94a3b8;">If you did not create a Staxis account, you can ignore this email.</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
};
