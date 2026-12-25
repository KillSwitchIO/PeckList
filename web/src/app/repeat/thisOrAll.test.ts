import { describe, expect, it } from 'vitest';
import { sampleTask, testContext } from '../../test/fixtures.ts';
import type { Task } from '../../core/types.ts';
import { shownOccurrence } from './thisOrAll.ts';

describe('the occurrence a task page shows', () => {
  const task: Task = {
    ...sampleTask(testContext(), 'list', 'Water the plants', 'V'),
    schedule: { start: '2026-11-02', end: null, allDay: true, timeZone: 'UTC' },
    recurrence: 'FREQ=WEEKLY',
  };

  it('is the one the address names, when that is a date to come', () => {
    expect(shownOccurrence(task, '2026-11-09')).toBe('2026-11-09');
    expect(shownOccurrence(task, '2026-10-01')).toBe('2026-11-02');
    expect(shownOccurrence(task, null)).toBe('2026-11-02');
  });

  // The address is anyone's to type or link: `?on=zzz` sorted after every date, was taken as the
  // day, and the page threw while drawing it (2026-12-24 review).
  it("is the task's own for anything in the address that is not a date", () => {
    for (const on of ['zzz', '2026-13-45', '2026-11-9', '9999', '2026-11-09T10:00', '']) {
      expect(shownOccurrence(task, on)).toBe('2026-11-02');
    }
  });
});
