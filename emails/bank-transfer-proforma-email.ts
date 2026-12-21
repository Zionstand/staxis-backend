const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;

/** Names and company titles are typed by clients; never trust them in HTML. */
const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const fmtDate = (d: Date) =>
  d.toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

export const BankTransferProformaEmail = ({
  firstName,
  code,
  lines,
  total,
  billingCycle,
  dueAt,
  bankName,
  accountName,
  accountNumber,
}: {
  firstName: string;
  code: string;
  lines: { name: string; amount: number }[];
  total: number;
  billingCycle: string;
  dueAt: Date;
  bankName: string;
  accountName: string;
  accountNumber: string;
}) => {
  const rows = lines
    .map(
      (l, i) => `
                    <tr style="background-color:${i % 2 === 0 ? '#ffffff' : '#f8fafc'};">
                      <td style="padding:12px 16px;font-size:14px;color:#0f172a;">${escapeHtml(l.name)}</td>
                      <td style="padding:12px 16px;font-size:14px;color:#0f172a;text-align:right;white-space:nowrap;">${naira(l.amount)}</td>
                    </tr>`,
    )
    .join('');
  const detail = (label: string, value: string) => `
                    <tr>
                      <td style="padding:8px 16px;font-size:13px;color:#64748b;width:40%;">${label}</td>
                      <td style="padding:8px 16px;font-size:14px;font-weight:700;color:#0f172a;">${value}</td>
                    </tr>`;

  return `
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Your Staxis proforma invoice</title>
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
                <p style="margin:8px 0 0 0;font-size:12px;color:#94a3b8;letter-spacing:1px;">Proforma invoice</p>
              </td>
            </tr>
            <tr>
              <td style="padding:40px;">
                <h2 style="margin:0 0 16px 0;font-size:22px;font-weight:700;color:#0f172a;">Here is your proforma invoice, ${escapeHtml(firstName)}.</h2>
                <p style="margin:0 0 24px 0;font-size:15px;color:#475569;line-height:1.7;">
                  It is attached as a PDF for your approval. Pay by bank transfer
                  using the details below. Your ${escapeHtml(billingCycle)}
                  subscription starts as soon as we confirm the money has arrived.
                  Please pay by <strong>${fmtDate(dueAt)}</strong>.
                </p>

                <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:6px;overflow:hidden;margin-bottom:24px;">
                  <tr style="background-color:#0f172a;">
                    <td style="padding:10px 16px;font-size:11px;font-weight:700;letter-spacing:1px;color:#ffffff;text-transform:uppercase;">Plan</td>
                    <td style="padding:10px 16px;font-size:11px;font-weight:700;letter-spacing:1px;color:#ffffff;text-transform:uppercase;text-align:right;">Amount</td>
                  </tr>${rows}
                  <tr style="background-color:#0f172a;">
                    <td style="padding:14px 16px;font-size:14px;font-weight:700;color:#ffffff;">Total to pay</td>
                    <td style="padding:14px 16px;font-size:16px;font-weight:700;color:#ffffff;text-align:right;">${naira(total)}</td>
                  </tr>
                </table>

                <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:6px;margin-bottom:24px;">
                  ${detail('Bank', escapeHtml(bankName))}
                  ${detail('Account name', escapeHtml(accountName))}
                  ${detail('Account number', escapeHtml(accountNumber))}
                  ${detail('Amount', naira(total))}
                  ${detail('Narration', escapeHtml(code))}
                </table>

                <p style="margin:0 0 8px 0;font-size:14px;color:#475569;line-height:1.7;">
                  Please put <strong>${escapeHtml(code)}</strong> in the transfer
                  narration so we can match your payment. Pay the exact amount; a
                  different amount has to be checked by hand and takes longer.
                </p>
                <p style="margin:0;font-size:14px;color:#475569;line-height:1.7;">
                  Questions? Reply to this email and we will help.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
};
