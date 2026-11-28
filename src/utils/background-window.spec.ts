import {
  backgroundWindowMinutes,
  DEFAULT_BACKGROUND_WINDOW_MIN,
  isWindowTick,
} from './background-window';

const at = (h: number, m: number) => new Date(Date.UTC(2026, 10, 28, h, m, 17));

describe('background window', () => {
  it('defaults to 20 minutes and reads the setting', () => {
    expect(backgroundWindowMinutes(undefined)).toBe(
      DEFAULT_BACKGROUND_WINDOW_MIN,
    );
    expect(DEFAULT_BACKGROUND_WINDOW_MIN).toBe(20);
    expect(backgroundWindowMinutes('')).toBe(20);
    expect(backgroundWindowMinutes('15')).toBe(15);
    expect(backgroundWindowMinutes('0')).toBe(0);
    expect(backgroundWindowMinutes('nope')).toBe(20);
    expect(backgroundWindowMinutes('-5')).toBe(20);
    expect(backgroundWindowMinutes('9999')).toBe(360);
  });

  it('is always a tick when off', () => {
    expect(isWindowTick(at(10, 7), 0)).toBe(true);
    expect(isWindowTick(at(10, 8), 0)).toBe(true);
  });

  it('ticks only on the shared boundary', () => {
    expect(isWindowTick(at(10, 0), 30)).toBe(true);
    expect(isWindowTick(at(10, 30), 30)).toBe(true);
    expect(isWindowTick(at(10, 1), 30)).toBe(false);
    expect(isWindowTick(at(10, 29), 30)).toBe(false);
    expect(isWindowTick(at(10, 15), 15)).toBe(true);
  });

  it('a minute cron fires the work twice an hour', () => {
    let work = 0;
    for (let m = 0; m < 60; m++) if (isWindowTick(at(10, m), 30)) work++;
    expect(work).toBe(2);
  });

  it('a job with its own cadence keeps it when the window is off', () => {
    expect(isWindowTick(at(10, 15), 0, 15)).toBe(true);
    expect(isWindowTick(at(10, 20), 0, 15)).toBe(false);
    expect(isWindowTick(at(10, 30), 0, 30)).toBe(true);
    expect(isWindowTick(at(10, 15), 0, 30)).toBe(false);
  });

  it('with a window set, a job with its own cadence follows the window', () => {
    expect(isWindowTick(at(10, 20), 20, 30)).toBe(true);
    expect(isWindowTick(at(10, 30), 20, 30)).toBe(false);
    expect(isWindowTick(at(10, 40), 20, 15)).toBe(true);
  });

  it('a 20 minute window works three times an hour', () => {
    let work = 0;
    for (let m = 0; m < 60; m++) if (isWindowTick(at(10, m), 20)) work++;
    expect(work).toBe(3);
  });
});
