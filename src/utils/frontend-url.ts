/**
 * FRONTEND_URL is a comma-separated CORS allow-list (e.g. "https://staxis.zionstand.com,https://www.staxis.zionstand.com").
 * Email templates and redirect links need only the primary origin without a trailing slash.
 */
export function primaryFrontendUrl(
  fallback = 'https://staxis.zionstand.com',
): string {
  const first = (process.env.FRONTEND_URL ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .find(Boolean);
  return (first || fallback).replace(/\/+$/, '');
}
