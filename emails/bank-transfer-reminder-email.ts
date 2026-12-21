const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Sent once before a proforma is due, and once when it closes unpaid. */
export const BankTransferReminderEmail = ({
  firstName,
  code,
  total,
  dueAt,
  closed,
  bank,
  url,
}: {
  firstName: string;
  code: string;
  total: number;
  dueAt: Date;
  closed: boolean;
  bank: { bankName: string; accountName: string; accountNumber: string } | null;
  url: string | null;
}) => {
  const due = dueAt.toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const safeCode = escapeHtml(code);
  const detail = (label: string, value: string) => `
                  <tr>
                    <td style="padding:8px 16px;font-size:13px;color:#64748b;width:40%;">${label}</td>
                    <td style="padding:8px 16px;font-size:14px;font-weight:700;color:#0f172a;">${escapeHtml(value)}</td>
                  </tr>`;
  const text = closed
    ? `Invoice ${safeCode} for ${naira(total)} was due on ${due}. We have not matched a payment to it, so it is now closed. <strong>If you have already paid, contact us with your transfer receipt</strong> and we will find it and start your plan. If you still want the service, you can request a new invoice from Billing at any time.`
    : `Invoice ${safeCode} for ${naira(total)} is due on <strong>${due}</strong>. If you have already paid, thank you. We will activate your plan once we confirm the transfer.`;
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
            <tr>
              <td style="background-color:#0f172a;padding:36px 40px;text-align:center;">
                <h1 style="margin:0;font-size:28px;font-weight:800;color:#ffffff;letter-spacing:2px;">STAXIS</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:40px;">
                <h2 style="margin:0 0 16px 0;font-size:22px;font-weight:700;color:#0f172a;">${closed ? 'Your invoice has closed' : 'Your invoice is due soon'}, ${escapeHtml(firstName)}.</h2>
                <p style="margin:0 0 24px 0;font-size:15px;color:#475569;line-height:1.7;">${text}</p>${
                  !closed && bank
                    ? `
                <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:6px;margin-bottom:24px;">${detail('Bank', bank.bankName)}${detail('Account name', bank.accountName)}${detail('Account number', bank.accountNumber)}${detail('Amount', naira(total))}${detail('Narration', code)}
                </table>`
                    : ''
                }${
                  url
                    ? `
                <a href="${escapeHtml(url)}" style="display:inline-block;background-color:#0f172a;color:#ffffff;font-size:14px;font-weight:700;padding:14px 24px;border-radius:6px;text-decoration:none;">${closed ? 'Contact us' : 'View invoice'}</a>`
                    : ''
                }
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
};
