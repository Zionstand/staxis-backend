// Background jobs each wake the database. A free Neon database sleeps after 5 idle minutes and
// only counts compute while awake, so a job that queries every minute keeps it awake all month.
// With a window set, scheduled jobs run only on a shared clock (minutes since midnight UTC that
// divide evenly by the window), so the database wakes once per window and sleeps in between.
// BACKGROUND_WINDOW_MIN: default 30, 0 = off (jobs run on their own schedule).
export const DEFAULT_BACKGROUND_WINDOW_MIN = 30;

export function backgroundWindowMinutes(
  raw: string | undefined = process.env.BACKGROUND_WINDOW_MIN,
): number {
  if (raw === undefined || raw.trim() === '')
    return DEFAULT_BACKGROUND_WINDOW_MIN;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_BACKGROUND_WINDOW_MIN;
  return Math.min(360, Math.floor(n));
}

// True when a job that fires every minute (or on its own finer schedule) should do its work now.
// The cron itself is in-process and free; only the work behind this check touches the database.
export function isWindowTick(
  now: Date = new Date(),
  windowMin: number = backgroundWindowMinutes(),
): boolean {
  if (windowMin <= 0) return true;
  const minutes = Math.floor(now.getTime() / 60_000);
  return minutes % windowMin === 0;
}
