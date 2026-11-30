/** A local day and, when the text gave one, a time: `{ date: 'YYYY-MM-DD', time: 'HH:mm' | null }`. */
export interface ParsedMoment {
  date: string;
  time: string | null;
}

/** A date (or a range) found in text, with where it sits. */
export interface DateMatch {
  /** Where the date text starts in the input, and how long it is */
  index: number;
  length: number;
  start: ParsedMoment;
  end: ParsedMoment | null;
  /**
   * True when the text said the year (on either end of a range): "dec 9 2026", not "dec 9" or
   * "dec 9 at 2026" (a time). Quick add's chip then shows the year, so a year read from four digits
   * the person meant as a time is plain to see (Ben, 2026-11-30). Absent means not said.
   */
  yearSaid?: boolean;
}

/**
 * Finds dates in free text, relative to a reference moment, for quick add (PL-022): "tomorrow
 * 3pm", "next fri", "oct 28 to oct 30", "9-11am". Dates in the past move forward (a bare "monday"
 * is the next one). Swap the library behind it by adding an adapter that passes
 * `adapters/dateParser.contract.ts`.
 */
export interface DateParser {
  find(text: string, reference: Date): DateMatch[];
}
