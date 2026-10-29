// Nigerian federal public holidays. Fixed dates and Easter-based dates are worked out here.
// The Islamic holidays move every year and are confirmed by the federal government only days
// before, so they are MOVABLE: staff enter the date and approve it. The same goes for any
// one-off day the government declares.

export type HolidayRule = 'FIXED' | 'EASTER' | 'MOVABLE';

export interface HolidayDefault {
  key: string;
  name: string;
  rule: HolidayRule;
  month?: number;
  day?: number;
  easterOffset?: number;
  subject: string;
  inAppMessage: string;
}

const BODY = (greeting: string) =>
  `<p>Hello {{firstName}},</p>
<p>${greeting}</p>
<p>Thank you for choosing Staxis. If you need anything over the holiday, raise a ticket from your dashboard and our team will respond as soon as we can.</p>
<p>Warm regards,<br/>The Staxis team</p>`;

const RAW: (HolidayDefault & { greeting: string })[] = [
  {
    key: 'new-year',
    name: "New Year's Day",
    rule: 'FIXED',
    month: 1,
    day: 1,
    subject: 'Happy New Year from Staxis',
    inAppMessage: 'Happy New Year from all of us at Staxis.',
    greeting:
      'Happy New Year from all of us at Staxis. Here is to a strong {{year}} for your business.',
  },
  {
    key: 'good-friday',
    name: 'Good Friday',
    rule: 'EASTER',
    easterOffset: -2,
    subject: 'Wishing you a blessed Good Friday',
    inAppMessage: 'Wishing you a blessed Good Friday.',
    greeting: 'Wishing you a blessed Good Friday from all of us at Staxis.',
  },
  {
    key: 'easter-monday',
    name: 'Easter Monday',
    rule: 'EASTER',
    easterOffset: 1,
    subject: 'Happy Easter from Staxis',
    inAppMessage: 'Happy Easter from all of us at Staxis.',
    greeting:
      'Happy Easter from all of us at Staxis. We hope you enjoy the long weekend.',
  },
  {
    key: 'workers-day',
    name: "Workers' Day",
    rule: 'FIXED',
    month: 5,
    day: 1,
    subject: "Happy Workers' Day from Staxis",
    inAppMessage: "Happy Workers' Day from all of us at Staxis.",
    greeting:
      "Happy Workers' Day. Thank you to you and your team for the work you do.",
  },
  {
    key: 'democracy-day',
    name: 'Democracy Day',
    rule: 'FIXED',
    month: 6,
    day: 12,
    subject: 'Happy Democracy Day from Staxis',
    inAppMessage: 'Happy Democracy Day from all of us at Staxis.',
    greeting: 'Happy Democracy Day from all of us at Staxis.',
  },
  {
    key: 'eid-al-fitr',
    name: 'Eid-el-Fitr',
    rule: 'MOVABLE',
    subject: 'Eid Mubarak from Staxis',
    inAppMessage: 'Eid Mubarak from all of us at Staxis.',
    greeting: 'Eid Mubarak to you and your family from all of us at Staxis.',
  },
  {
    key: 'eid-al-adha',
    name: 'Eid-el-Kabir',
    rule: 'MOVABLE',
    subject: 'Eid Mubarak from Staxis',
    inAppMessage: 'Eid Mubarak from all of us at Staxis.',
    greeting: 'Eid Mubarak to you and your family from all of us at Staxis.',
  },
  {
    key: 'mawlid',
    name: 'Eid-el-Maulud',
    rule: 'MOVABLE',
    subject: 'Happy Eid-el-Maulud from Staxis',
    inAppMessage: 'Happy Eid-el-Maulud from all of us at Staxis.',
    greeting: 'Happy Eid-el-Maulud from all of us at Staxis.',
  },
  {
    key: 'independence-day',
    name: 'Independence Day',
    rule: 'FIXED',
    month: 10,
    day: 1,
    subject: 'Happy Independence Day from Staxis',
    inAppMessage: 'Happy Independence Day from all of us at Staxis.',
    greeting: 'Happy Independence Day from all of us at Staxis.',
  },
  {
    key: 'christmas',
    name: 'Christmas Day',
    rule: 'FIXED',
    month: 12,
    day: 25,
    subject: 'Merry Christmas from Staxis',
    inAppMessage: 'Merry Christmas from all of us at Staxis.',
    greeting:
      'Merry Christmas from all of us at Staxis. We wish you and your family a joyful season.',
  },
  {
    key: 'boxing-day',
    name: 'Boxing Day',
    rule: 'FIXED',
    month: 12,
    day: 26,
    subject: 'Season’s greetings from Staxis',
    inAppMessage: 'Season’s greetings from all of us at Staxis.',
    greeting:
      'Season’s greetings from all of us at Staxis. Thank you for a good year together.',
  },
];

export type HolidaySeed = HolidayDefault & { content: string };

export const HOLIDAY_DEFAULTS: HolidaySeed[] = RAW.map(
  ({ greeting, ...h }) => ({
    ...h,
    content: BODY(greeting),
  }),
);

// Easter Sunday (Western), by the anonymous Gregorian algorithm. Returns [month, day].
export function easterSunday(year: number): [number, number] {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return [month, day];
}

const utc = (y: number, m: number, d: number) =>
  new Date(Date.UTC(y, m - 1, d));

// The calendar date of a fixed or Easter-based holiday in a year, or null for a movable one.
export function dateFor(
  c: {
    rule: HolidayRule;
    month?: number | null;
    day?: number | null;
    easterOffset?: number | null;
  },
  year: number,
): Date | null {
  if (c.rule === 'FIXED' && c.month && c.day) return utc(year, c.month, c.day);
  if (
    c.rule === 'EASTER' &&
    c.easterOffset !== null &&
    c.easterOffset !== undefined
  ) {
    const [m, d] = easterSunday(year);
    return utc(year, m, d + c.easterOffset);
  }
  return null;
}

// Today's date in Nigeria (UTC+1, no daylight saving) as a UTC-midnight Date.
export function lagosToday(now: Date = new Date()): Date {
  const lagos = new Date(now.getTime() + 60 * 60 * 1000);
  return utc(
    lagos.getUTCFullYear(),
    lagos.getUTCMonth() + 1,
    lagos.getUTCDate(),
  );
}

// The day a greeting should go out: the holiday date minus the campaign's lead days.
export function sendDay(holiday: Date, daysBefore: number): Date {
  return new Date(holiday.getTime() - daysBefore * 24 * 60 * 60 * 1000);
}

export const sameDay = (a: Date, b: Date) => a.getTime() === b.getTime();

export const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );

// Fills {{firstName}}, {{holiday}} and {{year}}. Values are escaped: names come from sign-up.
export function fill(
  template: string,
  vars: { firstName: string; holiday: string; year: number },
): string {
  return template
    .replace(/\{\{\s*firstName\s*\}\}/g, escapeHtml(vars.firstName))
    .replace(/\{\{\s*holiday\s*\}\}/g, escapeHtml(vars.holiday))
    .replace(/\{\{\s*year\s*\}\}/g, String(vars.year));
}
