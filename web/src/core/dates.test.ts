import { describe, expect, it } from 'vitest';
import {
  addMonths,
  instantOf,
  joinDateTime,
  localDateTimeOf,
  monthGrid,
  wallClock,
  monthOf,
  shiftMonths,
  weekday,
  deviceTimeZone,
  localTimeZone,
  setTimeZone,
} from './dates.ts';

describe('wallClock', () => {
  it('reads the zone behind or ahead of the browser, not the browser', () => {
    const now = new Date('2026-11-07T10:30:00Z');
    const read = (zone: string) => {
      const clock = wallClock(zone, now);
      return [
        clock.getFullYear(),
        clock.getMonth() + 1,
        clock.getDate(),
        clock.getHours(),
        clock.getMinutes(),
      ];
    };
    expect(read('Pacific/Pago_Pago')).toEqual([2026, 11, 6, 23, 30]);
    expect(read('Pacific/Kiritimati')).toEqual([2026, 11, 8, 0, 30]);
  });
});

describe('calendar helpers', () => {
  it('shifts months across years and finds weekdays', () => {
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-01');
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-01');
    expect(monthOf('2026-07-21')).toBe('2026-07');
    expect(weekday('2026-07-21')).toBe(2);
  });

  it('builds a 6-week grid starting on the chosen weekday', () => {
    const sunday = monthGrid('2026-07-21');
    expect(sunday).toHaveLength(42);
    expect(sunday[0]).toBe('2026-06-28');
    expect(sunday[3]).toBe('2026-07-01');
    const monday = monthGrid('2026-07-21', 1);
    expect(monday[0]).toBe('2026-06-29');
  });

  it('joins dates and times', () => {
    expect(joinDateTime('2026-07-21', '09:30')).toBe('2026-07-21T09:30');
    expect(joinDateTime('2026-07-21', null)).toBe('2026-07-21');
  });
});

describe('instants and wall clocks', () => {
  it('shows an instant in a time zone and converts back', () => {
    expect(localDateTimeOf('2026-10-21T15:30:00.000Z', 'America/Chicago')).toBe('2026-10-21T10:30');
    expect(localDateTimeOf('2026-10-21T15:30:00.000Z', 'UTC')).toBe('2026-10-21T15:30');
    expect(instantOf('2026-10-21', '10:30', 'America/Chicago')).toBe('2026-10-21T15:30:00.000Z');
    // Across a daylight-saving change (CST in December).
    expect(instantOf('2026-12-01', '09:00', 'America/Chicago')).toBe('2026-12-01T15:00:00.000Z');
    expect(instantOf('2026-10-21', '00:00', 'Asia/Tokyo')).toBe('2026-10-20T15:00:00.000Z');
  });
});

describe('shiftMonths', () => {
  it('keeps the day, clamped to the end of shorter months', () => {
    expect(shiftMonths('2026-10-21', 1)).toBe('2026-11-21');
    expect(shiftMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(shiftMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(shiftMonths('2026-12-15', 1)).toBe('2027-01-15');
  });
});

describe('the device time zone', () => {
  it('is read once for a burst of renders, and again a second later when the phone moved', () => {
    const real = Intl.DateTimeFormat;
    let zone = 'America/Chicago';
    let reads = 0;
    const fake = function (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      const format = new real(...args);
      if (args.length > 0) return format;
      reads += 1;
      return { resolvedOptions: () => ({ ...format.resolvedOptions(), timeZone: zone }) };
    } as unknown as typeof Intl.DateTimeFormat;
    Intl.DateTimeFormat = fake;
    try {
      const start = 1_900_000_000_000;
      expect(deviceTimeZone(start)).toBe('America/Chicago');
      for (let row = 0; row < 60; row++) deviceTimeZone(start + row);
      expect(reads).toBe(1);
      zone = 'Europe/Berlin';
      expect(deviceTimeZone(start + 999)).toBe('America/Chicago');
      expect(deviceTimeZone(start + 1_000)).toBe('Europe/Berlin');
      // A clock set back is read afresh, not trusted.
      zone = 'Asia/Tokyo';
      expect(deviceTimeZone(start - 5_000)).toBe('Asia/Tokyo');
    } finally {
      Intl.DateTimeFormat = real;
    }
  });
});

describe('the chosen time zone', () => {
  it('stands in for the device zone, ignores unknown names, and goes back on null', () => {
    const device = deviceTimeZone();
    setTimeZone('Asia/Tokyo');
    expect(localTimeZone()).toBe('Asia/Tokyo');
    setTimeZone('Not/AZone');
    expect(localTimeZone()).toBe(device);
    setTimeZone(null);
    expect(localTimeZone()).toBe(device);
  });
});
