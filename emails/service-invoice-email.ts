const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;

export const ServiceInvoiceEmail = ({
  firstName,
  invoiceNumber,
  reference,
  lines,
  total,
  dueAt,
  payUrl,
}: {
  firstName: string;
  invoiceNumber: number;
  reference: string;
  lines: { name: string; quantity: number; lineTotal: number }[];
  total: number;
  dueAt: Date | null;
  payUrl: string;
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

  return `
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Your Staxis invoice</title>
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
                <h2 style="margin:0 0 16px 0;font-size:22px;font-weight:700;color:#0f172a;">Your quote is approved, ${firstName}.</h2>
                <p style="margin:0 0 24px 0;font-size:15px;color:#475569;line-height:1.7;">
                  Invoice <strong>#INV-${String(invoiceNumber).padStart(6, '0')}</strong> is ready.
                  Work starts as soon as payment clears${
                    dueAt
                      ? `, and payment is due by <strong>${dueAt.toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' })}</strong>`
                      : ''
                  }.
                </p>

                <!-- Line items -->
                <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:6px;overflow:hidden;margin-bottom:24px;">
                  <tr style="background-color:#0f172a;">
                    <td style="padding:10px 16px;font-size:11px;font-weight:700;letter-spacing:1px;color:#ffffff;text-transform:uppercase;">Service</td>
                    <td style="padding:10px 16px;font-size:11px;font-weight:700;letter-spacing:1px;color:#ffffff;text-transform:uppercase;text-align:right;">Amount</td>
                  </tr>${rows}
                  <tr style="background-color:#0f172a;">
                    <td style="padding:14px 16px;font-size:14px;font-weight:700;color:#ffffff;">Total due</td>
                    <td style="padding:14px 16px;font-size:16px;font-weight:700;color:#ffffff;text-align:right;">${naira(total)}</td>
                  </tr>
                </table>

                <!-- CTA -->
                <table cellpadding="0" cellspacing="0" width="100%">
                  <tr>
                    <td align="center">
                      <a href="${payUrl}" style="display:inline-block;background-color:#e11d48;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;padding:14px 36px;border-radius:6px;">
                        Pay ${naira(total)}
                      </a>
                    </td>
                  </tr>
                </table>

                <p style="margin:24px 0 0 0;font-size:13px;color:#64748b;line-height:1.7;">
                  Reference <span style="font-family:monospace;">${reference}</span>. If the button doesn't work, paste this into your browser:<br />
                  <a href="${payUrl}" style="color:#e11d48;word-break:break-all;">${payUrl}</a>
                </p>
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td style="background-color:#f8fafc;border-top:1px solid #e2e8f0;padding:24px 40px;text-align:center;">
                <p style="margin:0;font-size:12px;color:#94a3b8;line-height:1.6;">
                  Questions about this invoice? Just reply to this email.<br />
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
