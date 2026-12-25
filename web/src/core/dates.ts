// Local calendar dates as `YYYY-MM-DD` strings. Schedules and due dates store a local date or
// local date-time plus a time zone, so "today" must be computed in that zone.

import type { LocalDateOrDateTime } from './types.ts';
import { dateTimeFormat } from './intl.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Zones the browser was asked about (asking costs a formatter each time).
const knownZones = new Map<string, boolean>();

function knows(zone: string): boolean {
  let known = knownZones.get(zone);
  if (known === undefined) {
    known = isTimeZone(zone);
    if (knownZones.size >= 1000) knownZones.clear();
    knownZones.set(zone, known);
  }
  return known;
}

/** Today's date in `timeZone` (IANA name), e.g. `2026-10-20`. */
export function todayIn(timeZone: string, now: number): string {
  const parts = dateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// Views ask for the day of the same instants (when tasks were completed) on every render: one
// conversion per instant and zone, kept (R-FB-94: 4,279 a render made Today 100 ms slower).
const instantDays = new Map<string, string>();

/** The local date (`YYYY-MM-DD`) of an ISO instant in `timeZone`. */
export function localDayOf(instant: string, timeZone: string): string {
  const key = `${timeZone}|${instant}`;
  let day = instantDays.get(key);
  if (day === undefined) {
    day = todayIn(timeZone, Date.parse(instant));
    if (instantDays.size >= 100_000) instantDays.clear();
    instantDays.set(key, day);
  }
  return day;
}

/** An instant's wall-clock date and time in `timeZone`, as `YYYY-MM-DDTHH:mm`. */
export function localDateTimeOf(instant: string, timeZone: string): string {
  const parts = dateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(Date.parse(instant)));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/**
 * The UTC instant (ISO, milliseconds) when the wall clock in `timeZone` shows `date` `time`.
 * In a skipped hour (daylight saving starts) it lands just after the gap.
 */
export function instantOf(date: string, time: string, timeZone: string): string {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  // Guess, then correct by the zone's offset at the guess (twice covers offset changes).
  let guess = wanted;
  for (let i = 0; i < 2; i += 1) {
    const shown = localDateTimeOf(new Date(guess).toISOString(), timeZone);
    const [sd, st] = shown.split('T') as [string, string];
    const [sy, smo, sdd] = sd.split('-').map(Number) as [number, number, number];
    const [sh, smi] = st.split(':').map(Number) as [number, number];
    guess += wanted - Date.UTC(sy, smo - 1, sdd, sh, smi);
  }
  return new Date(guess).toISOString();
}

let chosenTimeZone: string | null = null;

/**
 * Use `zone` as "local" from now on: the person's own setting, else the server's (spec: PL-086).
 * Null goes back to the device's. A name the browser does not know is ignored.
 */
export function setTimeZone(zone: string | null): void {
  chosenTimeZone = zone && isTimeZone(zone) ? zone : null;
}

/** Whether the browser knows `zone` as an IANA time zone. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * `now` as a Date whose local parts read the wall clock in `timeZone`. A date parser reads local
 * parts, so this is what makes its "today" and "9am" the person's and not the browser's. It is not
 * the real instant: use it only to read parts from. A time the browser's own zone skips moves
 * forward an hour, which changes the date only where a zone skips the hour before midnight.
 */
export function wallClock(timeZone: string, now: Date): Date {
  const [year, month, day, hour, minute] = localDateTimeOf(now.toISOString(), timeZone)
    .split(/[-T:]/)
    .map(Number) as [number, number, number, number, number];
  return new Date(year, month - 1, day, hour, minute);
}

/** How long the device's zone is kept before it is read again (it changes when the phone travels). */
const DEVICE_ZONE_KEPT_MS = 1_000;
let deviceZone: { zone: string; at: number } | null = null;

/**
 * The device's own time zone. Read from a new `Intl.DateTimeFormat`, which costs about a
 * millisecond on a phone, and every row asks for it on each render (through `useToday`): with 60
 * rows that was a third of the start (PL-149 round 2). So it is kept for a second, which every
 * render of one start shares, and a zone the phone moves to shows within a second.
 */
export function deviceTimeZone(now = Date.now()): string {
  if (deviceZone && now >= deviceZone.at && now - deviceZone.at < DEVICE_ZONE_KEPT_MS) {
    return deviceZone.zone;
  }
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  deviceZone = { zone, at: now };
  return zone;
}

/** The time zone "today" and every wall-clock time are in: chosen, else the device's. */
export function localTimeZone(): string {
  return chosenTimeZone ?? deviceTimeZone();
}

/** The date part of a local date or date-time. */
export function datePart(value: LocalDateOrDateTime): string {
  return value.slice(0, 10);
}

/** The time part (`HH:mm`) of a local date-time, or null for a plain date. */
export function timePart(value: LocalDateOrDateTime): string | null {
  return value.length > 10 ? value.slice(11, 16) : null;
}

export function addDays(date: string, days: number): string {
  if (!DATE.test(date)) throw new Error(`invalid date: ${date}`);
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  return shifted.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  const toUtc = (date: string) => {
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toUtc(to) - toUtc(from)) / 86_400_000);
}

/** `YYYY-MM` of a date. */
export function monthOf(date: string): string {
  return date.slice(0, 7);
}

/** First day of the month `offset` months after the month of `date`. */
export function addMonths(date: string, offset: number): string {
  const [y, m] = date.split('-').map(Number) as [number, number];
  const shifted = new Date(Date.UTC(y, m - 1 + offset, 1));
  return shifted.toISOString().slice(0, 10);
}

/** The same day `offset` months later, clamped to the month's last day (Jan 31 + 1 = Feb 28). */
export function shiftMonths(date: string, offset: number): string {
  const first = addMonths(date, offset);
  const [y, m] = first.split('-').map(Number) as [number, number];
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(Number(date.slice(8, 10)), lastDay);
  return `${first.slice(0, 8)}${String(day).padStart(2, '0')}`;
}

/** Day of week, 0 = Sunday. */
export function weekday(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * The 42 dates (6 weeks) shown for a month, starting on `weekStartsOn` (0 = Sunday).
 * `month` is any date in the month.
 */
export function monthGrid(month: string, weekStartsOn = 0): string[] {
  const first = `${monthOf(month)}-01`;
  const lead = (weekday(first) - weekStartsOn + 7) % 7;
  const start = addDays(first, -lead);
  return Array.from({ length: 42 }, (_, index) => addDays(start, index));
}

/** Combine a date and an optional `HH:mm` time into a local date or date-time. */
export function joinDateTime(date: string, time: string | null): LocalDateOrDateTime {
  return time ? `${date}T${time}` : date;
}

/**
 * A wall-clock value from one time zone as the wall clock in another shows the same moment. A
 * date without a time (all day) is the same date everywhere and stays as it is.
 */
export function shiftZone(
  value: LocalDateOrDateTime,
  from: string,
  to: string,
): LocalDateOrDateTime {
  const time = timePart(value);
  // A task's zone is any text as far as the schema goes, so one this browser does not know (a
  // zone newer than it, a typo through the API) arrives by sync, and a formatter made with it
  // throws: here that was every view, on every device, with nothing on screen. Such a time is
  // read as it stands, on the viewer's clock (as reminders and the server read it).
  if (time === null || from === to || !knows(from) || !knows(to)) return value;
  return localDateTimeOf(instantOf(datePart(value), time, from), to);
}
