// Internal alert to the team when a contact-form message lands. Plain, scannable,
// with a button straight to the admin inbox — mirrors notifyAdminsNewTicket.
import { primaryFrontendUrl } from '../src/utils/frontend-url';

export const AdminContactNotificationEmail = ({
  name,
  email,
  company,
  message,
  messageId,
}: {
  name: string;
  email: string;
  company?: string | null;
  message: string;
  messageId: string;
}) => {
  const frontend = primaryFrontendUrl('https://staxis.io');
  return `
    <div style="font-family:'Inter',sans-serif;max-width:600px;margin:0 auto;color:#0f172a">
      <h2 style="color:#0f172a;margin-bottom:4px">New contact message</h2>
      <p style="color:#64748b;margin-top:0;font-size:13px">Someone reached out through the website contact form.</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:14px">
        <tr>
          <td style="padding:6px 0;color:#64748b;width:110px">From</td>
          <td style="padding:6px 0;font-weight:600">${escapeHtml(name)} &lt;${escapeHtml(email)}&gt;</td>
        </tr>
        <tr>
          <td style="padding:6px 0;color:#64748b">Company</td>
          <td style="padding:6px 0">${company ? escapeHtml(company) : '—'}</td>
        </tr>
      </table>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:16px 18px;white-space:pre-wrap;font-size:14px;line-height:1.7">${escapeHtml(message)}</div>
      <p style="margin-top:24px">
        <a href="${frontend}/a/contact/${messageId}"
           style="background:#e11d48;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:700;display:inline-block">
          Open in inbox
        </a>
      </p>
      <p style="margin-top:16px;font-size:13px;color:#64748b">
        Reply directly to <a href="mailto:${escapeHtml(email)}" style="color:#e11d48">${escapeHtml(email)}</a>, or work it from the inbox.
      </p>
    </div>
  `;
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
