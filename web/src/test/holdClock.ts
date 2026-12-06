import { vi } from 'vitest';

/**
 * Holds the clock (Date only: timeouts stay real) until the returned release, or the test's
 * `vi.useRealTimers()`. For an action whose details read how long ago it was, as they open
 * (detailFocus.ts: a copy, a task just made, a keyboard open, each fresh for a second): a loaded
 * runner taking longer than that to draw them is not a person who waited, and must not count as
 * one (MR pipeline 3159918954: a copy opened with its title unfocused).
 */
export function holdClock(): () => void {
  vi.useFakeTimers({ toFake: ['Date'] });
  return () => vi.useRealTimers();
}
