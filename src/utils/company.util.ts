/**
 * Shared by onboarding's real company-creation step and payment's placeholder
 * company creation, so both paths produce IDs in the same format.
 */
export function generateCompanyId(name: string): string {
  const prefix = name
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
  const suffix = Array.from({ length: 4 }, () =>
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.charAt(
      Math.floor(Math.random() * 36),
    ),
  ).join('');
  return `${prefix}-${suffix}`;
}
