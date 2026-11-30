import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createChronoDateParser } from '../../adapters/chrono-date-parser.ts';
import { setIntlLocale } from '../../core/intl.ts';
import { parseQuickAdd } from '../../core/quickAdd.ts';
import type { WorkspaceFile } from '../../core/types.ts';
import { setDisplayPreferences } from '../format.ts';
import { quickAddWhen } from './quickAddWhen.ts';

// Monday, Nov 30 2026, 10:00 local time: the clock is pinned, never the real date.
const REFERENCE = new Date(2026, 10, 30, 10, 0);
const TODAY = '2026-11-30';
const parser = createChronoDateParser();
const workspace = { entities: { lists: [], tags: [] } } as unknown as WorkspaceFile;

/** The date chip for a line, as AddTaskInput shows it. */
function chip(text: string): string {
  const parsed = parseQuickAdd(text, { workspace, parser, reference: REFERENCE });
  const { start, end } = parsed.schedule!;
  return quickAddWhen(start, end, parsed.yearSaid.date, TODAY);
}

beforeEach(() => {
  setIntlLocale('en-US');
  setDisplayPreferences({ clockFormat: '12h' });
});

afterEach(() => {
  setIntlLocale(undefined);
  setDisplayPreferences({});
});

describe("quick add's date chip shows the year it read (Ben, 2026-11-30)", () => {
  it('shows a year typed, even this year', () => {
    expect(chip('Call Dec 9 2026')).toBe('Dec 9, 2026');
    expect(chip('Call 12/9/2026')).toBe('Dec 9, 2026');
    // "Today" would hide the year that was typed.
    expect(chip('Call Nov 30 2026')).toBe('Nov 30, 2026');
  });

  it('shows the year of a day in another year, typed or not', () => {
    expect(chip('Call Dec 9 2027')).toBe('Dec 9, 2027');
    expect(chip('Call Jan 5')).toBe('Jan 5, 2027');
  });

  it('keeps a day this year short when no year was typed', () => {
    expect(chip('Call Dec 9')).toBe('Wed, Dec 9');
    expect(chip('Call tomorrow')).toBe('Tomorrow');
    // A time with a dot is not a two-digit year (Dev 1's review).
    expect(chip('Call tomorrow at 9.26')).toBe('Tomorrow 9:26 AM');
  });

  it('shows a time as a time, never as a year', () => {
    expect(chip('Call Dec 9 at 17:00')).toBe('Wed, Dec 9 5:00 PM');
    expect(chip('Call Dec 9 at 1700')).toBe('Wed, Dec 9 5:00 PM');
    expect(chip('Call Dec 9 at 20:26')).toBe('Wed, Dec 9 8:26 PM');
    expect(chip('Call Dec 9 at 2026')).toBe('Wed, Dec 9 8:26 PM');
    setDisplayPreferences({ clockFormat: '24h' });
    expect(chip('Call Dec 9 at 2026')).toBe('Wed, Dec 9 20:26');
    expect(chip('Call Dec 9 2026 at 17:00')).toBe('Dec 9, 2026 17:00');
  });

  it('shows the year on both ends of a range with one typed', () => {
    expect(chip('Trip Dec 9 - Dec 12 2026')).toBe('Dec 9, 2026 - Dec 12, 2026');
  });

  it('shows the due date the same way', () => {
    const parsed = parseQuickAdd('Rent due Dec 9 2026', {
      workspace,
      parser,
      reference: REFERENCE,
    });
    expect(parsed.yearSaid).toEqual({ date: false, due: true });
    expect(quickAddWhen(parsed.due!, null, parsed.yearSaid.due, TODAY)).toBe('Dec 9, 2026');
  });

  it('adds the year to a date format without one', () => {
    setDisplayPreferences({ clockFormat: '12h', dateFormat: 'ddd D MMM' });
    expect(chip('Call Dec 9 2026')).toBe('Wed 9 Dec 2026');
    expect(chip('Call Jan 5')).toBe('Tue 5 Jan 2027');
    expect(chip('Call Dec 9')).toBe('Wed 9 Dec');
    // A format with the year says it once.
    setDisplayPreferences({ clockFormat: '12h', dateFormat: 'D MMM YYYY' });
    expect(chip('Call Dec 9 2026')).toBe('9 Dec 2026');
  });
});
