// Locale-aware display of local dates and times.
import { addDays, datePart, timePart } from '../core/dates.ts';
import { DATE_FORMAT_AUTO, formatDatePattern, isDatePattern } from '../core/dateFormat.ts';
import { t } from './i18n/i18n.ts';
import { dateTimeFormat, localeUses24h, phoneClockSetting } from '../core/intl.ts';

function toDate(date: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12));
}

/**
 * When a date shows its year. Left out: in another year only, in the automatic style (a date
 * format the user typed shows what it says). `other`: in another year, whatever the format.
 * `always`: always, as the full date rather than "Today" or "Tomorrow" (a year the text said, in
 * quick add's chip: Ben, 2026-11-30).
 */
export type YearShown = 'other' | 'always';

/** A user's date format with the year added when it has none ("ddd, D MMM" + 2026). */
function withYear(date: string, pattern: string, locale?: string): string {
  const text = formatDatePattern(date, pattern, locale);
  return /YYYY|yyyy|YY|yy/.test(pattern.replace(/\[[^\]]*\]/g, ''))
    ? text
    : `${text} ${date.slice(0, 4)}`;
}

/**
 * "Today", "Tomorrow", "Yesterday", "Thu, Oct 22" or "Oct 22, 2027" for other years; other days
 * in the user's own date format when they picked one (Settings > Dates). `year` says when the year
 * shows besides (YearShown).
 */
export function formatDay(date: string, today: string, locale?: string, year?: YearShown): string {
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  if (year === 'always') {
    if (display.dateFormat) return withYear(date, display.dateFormat, locale);
    return dateTimeFormat(locale, {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(toDate(date));
  }
  if (date === today) return t('date.today');
  if (date === addDays(today, 1)) return t('date.tomorrow');
  if (date === addDays(today, -1)) return t('date.yesterday');
  if (display.dateFormat) {
    return year === 'other' && !sameYear
      ? withYear(date, display.dateFormat, locale)
      : formatDatePattern(date, display.dateFormat, locale);
  }
  return dateTimeFormat(locale, {
    timeZone: 'UTC',
    weekday: sameYear ? 'short' : undefined,
    month: 'short',
    day: 'numeric',
    year: sameYear ? undefined : 'numeric',
  }).format(toDate(date));
}

/** "October" for a month of this year, "October 2027" for other years. `month` is `YYYY-MM`. */
export function formatMonth(month: string, today: string, locale?: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return dateTimeFormat(locale, {
    timeZone: 'UTC',
    month: 'long',
    year: month.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric',
  }).format(new Date(Date.UTC(y, m - 1, 15)));
}

// How the user likes dates shown (Settings, PL-025): set from the open workspace's settings
// (WorkspaceTheme) before anything renders, like the locale.
const display = {
  clock: 'auto' as 'auto' | '12h' | '24h',
  weekStart: 0 as 0 | 1,
  dateFormat: null as string | null,
};

export function setDisplayPreferences(settings: {
  clockFormat?: 'auto' | '12h' | '24h' | undefined;
  weekStart?: 0 | 1 | undefined;
  dateFormat?: string | undefined;
}) {
  // Absent is automatic (schema 22): the language's own clock.
  display.clock = settings.clockFormat ?? 'auto';
  display.weekStart = settings.weekStart ?? 0;
  const pattern = settings.dateFormat;
  display.dateFormat =
    pattern && pattern !== DATE_FORMAT_AUTO && isDatePattern(pattern) ? pattern : null;
}

/** Whether dates follow a pattern the user typed (not the automatic style). */
export const customDateFormat = () => display.dateFormat !== null;

/**
 * What Automatic gives (schema 22): on a phone that told its own 12/24-hour setting, that setting
 * (Manager, rc.2: the stronger signal there); elsewhere the language's own (the picked language,
 * else the browser's).
 */
export const automaticIs24 = () => phoneClockSetting() ?? localeUses24h();

/** Whether times show on a 24-hour clock: the one picked in Settings > Dates, else Automatic's, as of now. */
export const clockIs24 = () =>
  display.clock === '24h' || (display.clock === 'auto' && automaticIs24());

/**
 * The clock for the Android shell's own screens (shell api 17): null while they should follow the
 * phone's own setting live (Automatic, on a phone that told its setting), else the picked clock.
 */
export const phoneScreensClock = (): boolean | null =>
  display.clock === 'auto' && phoneClockSetting() !== undefined ? null : clockIs24();

/** The first day of the week in calendars: 0 Sunday, 1 Monday. */
export const weekStart = () => display.weekStart;

/** Display a 24-hour `HH:mm` on the user's clock: "9:00 AM", or "09:00" on a 24-hour clock. */
export function formatTime(time: string, locale?: string, hour12 = !clockIs24()): string {
  const [h, m] = time.split(':').map(Number) as [number, number];
  return dateTimeFormat(locale, {
    timeZone: 'UTC',
    hour: hour12 ? 'numeric' : '2-digit',
    minute: '2-digit',
    hour12,
  }).format(new Date(Date.UTC(2000, 0, 1, h, m)));
}

/** An hour on the time grid's edge: "10 PM", or "22:00" on a 24-hour clock. */
export function formatHour(hour: number, locale?: string): string {
  if (clockIs24()) return `${String(hour).padStart(2, '0')}:00`;
  return dateTimeFormat(locale, { timeZone: 'UTC', hour: 'numeric', hour12: true }).format(
    new Date(Date.UTC(2000, 0, 1, hour)),
  );
}

/** A local date or date-time for display: "Today 9:00 AM", "Thu, Oct 22". */
export function formatWhen(
  value: string,
  today: string,
  locale?: string,
  year?: YearShown,
): string {
  const day = formatDay(datePart(value), today, locale, year);
  const time = timePart(value);
  return time ? `${day} ${formatTime(time, locale)}` : day;
}

/**
 * A time span for display: "Today 9:00 AM - 11:00 AM" on one day, "Today - Thu, Oct 22" all day
 * over several days, "Today 9:00 AM - Thu, Oct 22 5:00 PM" otherwise.
 */
export function formatSpan(
  start: string,
  end: string,
  today: string,
  locale?: string,
  year?: YearShown,
): string {
  const startText = formatWhen(start, today, locale, year);
  const endTime = timePart(end);
  if (datePart(start) === datePart(end)) {
    return endTime ? `${startText} - ${formatTime(endTime, locale)}` : startText;
  }
  return `${startText} - ${formatWhen(end, today, locale, year)}`;
}

/** A size for display: "512 B", "12 KB", "3.4 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
