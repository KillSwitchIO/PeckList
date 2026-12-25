// Repeating tasks (spec: PL-060): RFC 5545 RRULE text in `task.recurrence`, worked out on the
// task's local dates, so a 9:00 task stays at 9:00 through clock changes. Covers what the picker
// offers: FREQ (daily, weekly, monthly, yearly), INTERVAL, BYDAY (with an ordinal for months:
// 2TU, -1FR), BYMONTHDAY (negative from the month's end), BYMONTH, COUNT and UNTIL, plus
// X-PL-FROM=COMPLETION for TickTick's "repeat from the completion date" and X-PL-SKIP for the
// dates one occurrence was skipped on (like EXDATE: a skipped date still counts toward COUNT).
// The server works them out the same way (Recurrence.cs); both pass schema/fixtures/recurrence.

import { addDays, daysBetween, weekday } from './dates.ts';

export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

/** A weekday (0 Sunday) and, in a month or year, which one (1 first, -1 last). */
export interface ByDay {
  weekday: number;
  nth?: number;
}

export interface Recurrence {
  freq: Frequency;
  interval: number;
  byDay?: ByDay[];
  byMonthDay?: number[];
  byMonth?: number[];
  /** Occurrences left, this one included */
  count?: number;
  /** Last date it may fall on (YYYY-MM-DD) */
  until?: string;
  /** The next date counts from when it was done, not from its date */
  fromCompletion?: boolean;
  /** Dates (YYYY-MM-DD, sorted) whose occurrence is skipped */
  skip?: string[];
}

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
const FREQS: readonly Frequency[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];

/** A rule from RRULE text (with or without the "RRULE:" prefix), or null when it is not one we keep. */
export function parseRule(text: string | null | undefined): Recurrence | null {
  if (!text) return null;
  const parts = new Map(
    text
      .replace(/^RRULE:/i, '')
      .split(';')
      .map((part) => part.split('=') as [string, string])
      .filter(([key, value]) => key && value !== undefined)
      .map(([key, value]) => [key.toUpperCase(), value.toUpperCase()]),
  );
  const freq = parts.get('FREQ') as Frequency | undefined;
  if (!freq || !FREQS.includes(freq)) return null;
  const interval = Number(parts.get('INTERVAL') ?? 1);
  if (!Number.isInteger(interval) || interval < 1) return null;
  const rule: Recurrence = { freq, interval };
  const byDay = parts.get('BYDAY');
  if (byDay) {
    const days = byDay.split(',').map((each) => {
      const match = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(each);
      if (!match) return null;
      const found: ByDay = { weekday: DAY_CODES.indexOf(match[2] as (typeof DAY_CODES)[number]) };
      if (match[1]) found.nth = Number(match[1]);
      return found;
    });
    if (days.some((each) => each === null)) return null;
    rule.byDay = days as ByDay[];
  }
  const numbers = (key: string, ok: (value: number) => boolean) => {
    const value = parts.get(key);
    if (!value) return undefined;
    const list = value.split(',').map(Number);
    return list.every((each) => Number.isInteger(each) && ok(each)) ? list : null;
  };
  const byMonthDay = numbers('BYMONTHDAY', (day) => day !== 0 && day >= -31 && day <= 31);
  const byMonth = numbers('BYMONTH', (month) => month >= 1 && month <= 12);
  if (byMonthDay === null || byMonth === null) return null;
  if (byMonthDay) rule.byMonthDay = byMonthDay;
  if (byMonth) rule.byMonth = byMonth;
  const count = parts.get('COUNT');
  if (count) {
    const value = Number(count);
    if (!Number.isInteger(value) || value < 1) return null;
    rule.count = value;
  }
  const until = parts.get('UNTIL');
  if (until) {
    const match = /^(\d{4})(\d{2})(\d{2})/.exec(until);
    if (!match) return null;
    rule.until = `${match[1]}-${match[2]}-${match[3]}`;
  }
  if (parts.get('X-PL-FROM') === 'COMPLETION') rule.fromCompletion = true;
  const skip = parts.get('X-PL-SKIP');
  if (skip) {
    const dates = skip.split(',').map((each) => /^(\d{4})(\d{2})(\d{2})$/.exec(each));
    if (dates.some((each) => !each)) return null;
    rule.skip = [...new Set(dates.map((each) => `${each![1]}-${each![2]}-${each![3]}`))].sort();
  }
  return rule;
}

/** RRULE text for a rule (in a stable order, so the same rule is the same text). */
export function formatRule(rule: Recurrence): string {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.byDay?.length) {
    parts.push(
      `BYDAY=${rule.byDay.map((day) => `${day.nth ?? ''}${DAY_CODES[day.weekday]}`).join(',')}`,
    );
  }
  if (rule.byMonthDay?.length) parts.push(`BYMONTHDAY=${rule.byMonthDay.join(',')}`);
  if (rule.byMonth?.length) parts.push(`BYMONTH=${rule.byMonth.join(',')}`);
  if (rule.count !== undefined) parts.push(`COUNT=${rule.count}`);
  if (rule.until) parts.push(`UNTIL=${rule.until.replace(/-/g, '')}`);
  if (rule.fromCompletion) parts.push('X-PL-FROM=COMPLETION');
  if (rule.skip?.length)
    parts.push(`X-PL-SKIP=${rule.skip.map((date) => date.replace(/-/g, '')).join(',')}`);
  return parts.join(';');
}

const parts = (date: string) => date.split('-').map(Number) as [number, number, number];
const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();
const pad = (value: number) => String(value).padStart(2, '0');

/** `date` plus `days`, or null past the year 9999 (where a date has no `YYYY-MM-DD`). */
function addDaysWithin(date: string, days: number): string | null {
  const [y, m, d] = parts(date);
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  return Number.isNaN(shifted.getTime()) || shifted.getUTCFullYear() > 9999
    ? null
    : shifted.toISOString().slice(0, 10);
}

/** Which of its weekday a date is in its month: 1 first ... and -1 last, -2 second to last. */
function nthOfMonth(date: string): { first: number; last: number } {
  const [year, month, day] = parts(date);
  return { first: Math.ceil(day / 7), last: -Math.ceil((daysInMonth(year, month) - day + 1) / 7) };
}

/**
 * Whether the series is tied to days of its own (weekly on Tuesday, monthly on the 15th or the
 * last Friday, yearly), so only those days are its dates. A plain interval (every 2 days, every
 * 6 months, anything counted from completion) has no such day: any date can start it.
 */
export function fixedDays(rule: Recurrence): boolean {
  if (rule.fromCompletion) return false;
  return Boolean(rule.byDay?.length || rule.byMonthDay?.length) || rule.freq === 'YEARLY';
}

/** RFC 5545 weeks start on Monday unless WKST says otherwise. */
const weekOf = (date: string) => addDays(date, -((weekday(date) + 6) % 7));

/** Whether `date` is an occurrence of the series that `start` is one of. */
function matches(rule: Recurrence, start: string, date: string): boolean {
  const [sy, sm, sd] = parts(start);
  const [y, m, d] = parts(date);
  const day = weekday(date);
  const dayFits = (byDay: ByDay[] | undefined) =>
    byDay?.some((each) => {
      if (each.weekday !== day) return false;
      if (each.nth === undefined) return true;
      const { first, last } = nthOfMonth(date);
      return each.nth === first || each.nth === last;
    }) ?? false;
  const monthDayFits = (byMonthDay: number[] | undefined) =>
    byMonthDay?.some((each) => (each > 0 ? each === d : daysInMonth(y, m) + each + 1 === d)) ??
    false;
  switch (rule.freq) {
    case 'DAILY':
      return daysBetween(start, date) % rule.interval === 0 && (!rule.byDay || dayFits(rule.byDay));
    case 'WEEKLY': {
      const weeks = daysBetween(weekOf(start), weekOf(date)) / 7;
      if (weeks % rule.interval !== 0) return false;
      return rule.byDay?.length ? dayFits(rule.byDay) : day === weekday(start);
    }
    case 'MONTHLY': {
      const months = (y - sy) * 12 + (m - sm);
      if (months % rule.interval !== 0) return false;
      if (rule.byMonthDay?.length) return monthDayFits(rule.byMonthDay);
      if (rule.byDay?.length) return dayFits(rule.byDay);
      return d === sd;
    }
    case 'YEARLY': {
      if ((y - sy) % rule.interval !== 0) return false;
      if (!(rule.byMonth ?? [sm]).includes(m)) return false;
      if (rule.byMonthDay?.length) return monthDayFits(rule.byMonthDay);
      if (rule.byDay?.length) return dayFits(rule.byDay);
      return d === sd;
    }
  }
}

/** Years, in days, to look ahead: enough for Feb 29 every four years at any interval. */
const LOOK_AHEAD_DAYS = 366 * 8;

// A rule from elsewhere can have any interval (INTERVAL=3000000): its next date is past the last
// date there is. That is a series that has ended (as the server reads it), not a date that cannot
// be written, and the days up to it are not stepped through one by one.
const LAST_DATE = '9999-12-01';
const within = (year: number) => Number.isSafeInteger(year) && year <= 9999;

/**
 * `date` (on or after `start`) when it is in a day, week, month or year the interval lands on,
 * else the first day of the next one that is; null when that is past the last date there is.
 * So a rule every 3,000,000 days is one step, not three million.
 */
function inPeriod(rule: Recurrence, start: string, date: string): string | null {
  const every = rule.interval;
  if (every === 1) return date;
  const [sy, sm] = parts(start);
  const [y, m] = parts(date);
  switch (rule.freq) {
    case 'DAILY': {
      const over = daysBetween(start, date) % every;
      return over === 0 ? date : addDaysWithin(date, every - over);
    }
    case 'WEEKLY': {
      const week = weekOf(date);
      const over = (daysBetween(weekOf(start), week) / 7) % every;
      return over === 0 ? date : addDaysWithin(week, (every - over) * 7);
    }
    case 'MONTHLY': {
      const over = ((y - sy) * 12 + (m - sm)) % every;
      if (over === 0) return date;
      const months = m - 1 + (every - over);
      const year = y + Math.floor(months / 12);
      return within(year) ? `${String(year).padStart(4, '0')}-${pad((months % 12) + 1)}-01` : null;
    }
    case 'YEARLY': {
      const over = (y - sy) % every;
      if (over === 0) return date;
      const year = y + (every - over);
      return within(year) ? `${String(year).padStart(4, '0')}-01-01` : null;
    }
  }
}

/**
 * The date after `after` the series falls on, counted from `start` (the task's date): its next
 * date, or null when the series is over (UNTIL passed, or nothing within reach).
 */
export function nextOccurrence(rule: Recurrence, start: string, after: string): string | null {
  let date: string | null = addDays(after < start ? addDays(start, -1) : after, 1);
  // Days looked at, all in a period the interval lands on (the others are stepped over whole):
  // as far ahead, in such periods, as looking at every day of LOOK_AHEAD_DAYS * interval was.
  for (let step = 0; step < LOOK_AHEAD_DAYS; step += 1) {
    date = date && inPeriod(rule, start, date);
    if (date === null || date > LAST_DATE) return null;
    if (rule.until && date > rule.until) return null;
    if (matches(rule, start, date)) return date;
    date = addDays(date, 1);
  }
  return null;
}

/** "Every interval units" counted from the day it was done (TickTick's from-completion). */
export function nextFromCompletion(rule: Recurrence, done: string): string | null {
  const [y, m, d] = parts(done);
  switch (rule.freq) {
    case 'DAILY':
    case 'WEEKLY': {
      const days = rule.interval * (rule.freq === 'WEEKLY' ? 7 : 1);
      // Further than any date reaches from any year (10,000 years of days).
      return days < 3_660_000 ? addDaysWithin(done, days) : null;
    }
    case 'MONTHLY': {
      const months = m - 1 + rule.interval;
      const year = y + Math.floor(months / 12);
      const month = (months % 12) + 1;
      if (!within(year)) return null;
      return `${year}-${pad(month)}-${pad(Math.min(d, daysInMonth(year, month)))}`;
    }
    case 'YEARLY': {
      const year = y + rule.interval;
      if (!within(year)) return null;
      return `${year}-${pad(m)}-${pad(Math.min(d, daysInMonth(year, m)))}`;
    }
  }
}

/**
 * Where a repeating task goes next when one occurrence is done: its next date, and the rule to
 * keep (COUNT less the occurrences passed, skipped ones too; skips before the new date dropped),
 * or null when this was the last.
 */
export function advance(
  rule: Recurrence,
  current: string,
  doneOn: string,
): { date: string; rule: Recurrence } | null {
  const skipped = new Set(rule.skip);
  let left = rule.count;
  let date: string | null = current;
  do {
    if (left !== undefined && left <= 1) return null;
    date = rule.fromCompletion
      ? nextFromCompletion(rule, date === current ? doneOn : date)
      : nextOccurrence(rule, current, date);
    if (!date || (rule.until && date > rule.until)) return null;
    if (left !== undefined) left -= 1;
  } while (skipped.has(date));
  const next: Recurrence = { ...rule };
  if (left !== undefined) next.count = left;
  const later = (rule.skip ?? []).filter((each) => each > date!);
  if (later.length) next.skip = later;
  else delete next.skip;
  return { date, rule: next };
}

/**
 * The dates after `current` (the task's own date) that the series falls on, from `from` to `to`
 * (inclusive), skipped ones left out, at most `limit` of them. None for a series that counts
 * from completion: its next date is not known until it is done.
 */
export function upcomingDates(
  rule: Recurrence,
  current: string,
  from: string,
  to: string,
  limit = 400,
): string[] {
  if (rule.fromCompletion) return [];
  const dates: string[] = [];
  let step: { date: string; rule: Recurrence } | null = { date: current, rule };
  while (dates.length < limit) {
    step = advance(step.rule, step.date, step.date);
    if (!step || step.date > to) break;
    if (step.date >= from) dates.push(step.date);
  }
  return dates;
}

/** The weekday codes in rule order, for labels. */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
