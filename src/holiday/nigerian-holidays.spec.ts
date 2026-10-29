import {
  dateFor,
  easterSunday,
  escapeHtml,
  fill,
  HOLIDAY_DEFAULTS,
  lagosToday,
  sendDay,
} from './nigerian-holidays';

const iso = (d: Date | null) => d?.toISOString().slice(0, 10);

describe('Nigerian holiday calendar', () => {
  it('works out Easter Sunday', () => {
    expect(easterSunday(2024)).toEqual([3, 31]);
    expect(easterSunday(2025)).toEqual([4, 20]);
    expect(easterSunday(2026)).toEqual([4, 5]);
    expect(easterSunday(2027)).toEqual([3, 28]);
  });

  it('places Good Friday and Easter Monday from Easter', () => {
    const goodFriday = HOLIDAY_DEFAULTS.find((h) => h.key === 'good-friday')!;
    const monday = HOLIDAY_DEFAULTS.find((h) => h.key === 'easter-monday')!;
    expect(iso(dateFor(goodFriday, 2026))).toBe('2026-04-03');
    expect(iso(dateFor(monday, 2026))).toBe('2026-04-06');
    expect(iso(dateFor(goodFriday, 2027))).toBe('2027-03-26');
  });

  it('places the fixed holidays', () => {
    const find = (k: string) => HOLIDAY_DEFAULTS.find((h) => h.key === k)!;
    expect(iso(dateFor(find('new-year'), 2027))).toBe('2027-01-01');
    expect(iso(dateFor(find('workers-day'), 2027))).toBe('2027-05-01');
    expect(iso(dateFor(find('democracy-day'), 2027))).toBe('2027-06-12');
    expect(iso(dateFor(find('independence-day'), 2026))).toBe('2026-10-01');
    expect(iso(dateFor(find('christmas'), 2026))).toBe('2026-12-25');
    expect(iso(dateFor(find('boxing-day'), 2026))).toBe('2026-12-26');
  });

  it('leaves the Islamic holidays for staff to enter', () => {
    for (const key of ['eid-al-fitr', 'eid-al-adha', 'mawlid']) {
      const h = HOLIDAY_DEFAULTS.find((x) => x.key === key)!;
      expect(h.rule).toBe('MOVABLE');
      expect(dateFor(h, 2026)).toBeNull();
    }
  });

  it('has every federal holiday once', () => {
    expect(new Set(HOLIDAY_DEFAULTS.map((h) => h.key)).size).toBe(11);
  });

  it('reads the date in Nigeria, one hour ahead of UTC', () => {
    expect(iso(lagosToday(new Date('2026-10-31T22:59:00Z')))).toBe(
      '2026-10-31',
    );
    expect(iso(lagosToday(new Date('2026-10-31T23:00:00Z')))).toBe(
      '2026-11-01',
    );
  });

  it('counts the lead days back from the holiday', () => {
    expect(iso(sendDay(new Date('2026-12-25T00:00:00Z'), 1))).toBe(
      '2026-12-24',
    );
    expect(iso(sendDay(new Date('2026-12-25T00:00:00Z'), 0))).toBe(
      '2026-12-25',
    );
  });

  it('fills the placeholders and escapes the name', () => {
    expect(
      fill('Hi {{ firstName }}, happy {{holiday}} {{year}}', {
        firstName: '<b>Ada</b>',
        holiday: 'Easter',
        year: 2026,
      }),
    ).toBe('Hi &lt;b&gt;Ada&lt;/b&gt;, happy Easter 2026');
    expect(escapeHtml(`a&b"c'`)).toBe('a&amp;b&quot;c&#39;');
  });
});
