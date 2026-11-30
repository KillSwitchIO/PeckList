// What quick add's date chips say (AddTaskInput): the day and time it read, and the year whenever
// the text said one or the day falls in another year (Ben, 2026-11-30: "Likely part of the fix is
// showing the year in the chip"). So "dec 9 2026" shows "Dec 9, 2026" and "dec 9 at 2026" shows
// the day at 8:26 PM, and four digits read as a year can't pass for a time. A day this year with no
// year typed stays short, as before.
import type { ParsedMoment } from '../../ports/dateParser.ts';
import { formatSpan, formatWhen } from '../format.ts';

const asValue = (moment: ParsedMoment) =>
  moment.time ? `${moment.date}T${moment.time}` : moment.date;

export function quickAddWhen(
  start: ParsedMoment,
  end: ParsedMoment | null,
  yearSaid: boolean,
  today: string,
  locale?: string,
): string {
  const year = yearSaid ? 'always' : 'other';
  return end
    ? formatSpan(asValue(start), asValue(end), today, locale, year)
    : formatWhen(asValue(start), today, locale, year);
}
