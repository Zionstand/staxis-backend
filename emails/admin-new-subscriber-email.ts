import { primaryFrontendUrl } from '../src/utils/frontend-url';

export const AdminNewSubscriberEmail = ({
  userFirstName,
  userLastName,
  userEmail,
  registeredAt,
}: {
  userFirstName: string;
  userLastName: string;
  userEmail: string;
  registeredAt: Date;
}) => {
  const registeredAtStr = registeredAt.toLocaleString('en-NG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return `
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>New Registration | Staxis Admin</title>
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
                <h1 style="margin:0;font-size:22px;font-weight:800;color:#ffffff;letter-spacing:2px;text-transform:uppercase;">NEW REGISTRATION</h1>
              </td>
            </tr>

            <!-- Alert Banner -->
            <tr>
              <td style="background-color:#fefce8;padding:14px 40px;text-align:center;border-bottom:1px solid #fde68a;">
                <p style="margin:0;font-size:14px;font-weight:600;color:#92400e;">A new user has created a Staxis account.</p>
              </td>
            </tr>

            <!-- Body -->
            <tr>
              <td style="padding:32px 40px;">
                <p style="margin:0 0 20px 0;font-size:14px;color:#64748b;">Here are the registration details:</p>

                <!-- Details Table -->
                <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">
                  <tr>
                    <td style="background-color:#f8fafc;padding:12px 16px;border-bottom:1px solid #e2e8f0;">
                      <p style="margin:0;font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;">User Details</p>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;width:40%;">Full Name</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;border-bottom:1px solid #f1f5f9;">${userFirstName} ${userLastName}</td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;">Email Address</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;border-bottom:1px solid #f1f5f9;">
                      <a href="mailto:${userEmail}" style="color:#f59e0b;text-decoration:none;">${userEmail}</a>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#64748b;">Registered At</td>
                    <td style="padding:12px 16px;font-size:13px;font-weight:600;color:#0f172a;">${registeredAtStr}</td>
                  </tr>
                </table>

                <!-- CTA -->
                <table cellpadding="0" cellspacing="0" width="100%" style="margin-top:28px;">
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
