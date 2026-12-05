import { describe, expect, it } from 'vitest';
import { fakeRow } from '../../../test/fakeCalendars.ts';
import {
  actionApplies,
  filterFromSearch,
  historyCounts,
  inlineAction,
  massTarget,
  matchingCount,
  rowActions,
  safeEventUrl,
  searchFromFilter,
} from './model.ts';

describe('Sync Manager rows (PL-134)', () => {
  it('offers what each state can do, and nothing the server would refuse', () => {
    expect(rowActions(fakeRow())).toEqual(['open_task', 'unpair', 'leave_out']);
    expect(rowActions(fakeRow({ state: 'waiting', eventId: null }))).toEqual([
      'open_task',
      'leave_out',
    ]);
    expect(rowActions(fakeRow({ state: 'left_out' }))).toEqual(['open_task', 'include']);
    expect(rowActions(fakeRow({ state: 'attention', reason: 'refused' }))).toEqual([
      'open_task',
      'retry',
      'unpair',
      'leave_out',
    ]);
    expect(
      rowActions(
        fakeRow({
          state: 'attention',
          reason: 'ambiguous_series',
          eventId: null,
          candidates: ['e1', 'e2'],
        }),
      ),
    ).toEqual(['open_task', 'pair', 'leave_out']);
    // No candidates left to pick: Retry instead of a Pair again that can't be done.
    expect(
      rowActions(
        fakeRow({ state: 'attention', reason: 'ambiguous_series', eventId: null, candidates: [] }),
      ),
    ).toEqual(['open_task', 'retry', 'leave_out']);
  });

  it('lets a skipped event be imported only for reasons the server allows', () => {
    const event = (reason: string) =>
      fakeRow({ section: 'calendar', state: 'skipped', taskId: null, reason });
    expect(rowActions(event('not_imported'))).toEqual(['import', 'skip']);
    expect(rowActions(event('skipped'))).toEqual(['import']);
    expect(rowActions(event('in_the_past'))).toEqual(['import']);
    expect(rowActions(event('not_organizer'))).toEqual([]);
    expect(rowActions(event('unpaired'))).toEqual([]);
    expect(rowActions(fakeRow({ section: 'calendar', state: 'shown', taskId: null }))).toEqual([]);
  });

  it('puts the fix a row needs on the row itself', () => {
    expect(inlineAction(fakeRow())).toBeNull();
    expect(inlineAction(fakeRow({ state: 'attention', reason: 'refused' }))).toBe('retry');
    expect(
      inlineAction(fakeRow({ state: 'attention', reason: 'ambiguous_series', candidates: ['e1'] })),
    ).toBe('pair');
    expect(
      inlineAction(
        fakeRow({ section: 'calendar', state: 'skipped', taskId: null, reason: 'not_imported' }),
      ),
    ).toBe('import');
  });

  it('opens only Google Calendar pages over https', () => {
    expect(safeEventUrl('https://www.google.com/calendar/event?eid=abc')).toBe(
      'https://www.google.com/calendar/event?eid=abc',
    );
    expect(safeEventUrl('https://calendar.google.com/calendar/r/eventedit/abc')).not.toBeNull();
    for (const bad of [
      null,
      undefined,
      '',
      'http://www.google.com/calendar/event?eid=abc',
      'javascript:alert(1)',
      'https://www.google.com/url?q=https://example.com',
      'https://www.google.com.example.com/calendar/event',
      'https://evil.example/calendar/event',
      'https://someone@calendar.google.com/calendar/event',
      'https://calendar.google.com:8443/calendar/event',
      'https://www.google.com/calendarx',
      '/calendar/event',
    ])
      expect(safeEventUrl(bad)).toBeNull();
    // A row whose link doesn't pass offers no Open in Google Calendar.
    expect(rowActions(fakeRow({ eventUrl: 'https://evil.example/calendar' }))).not.toContain(
      'open_event',
    );
    expect(
      rowActions(fakeRow({ eventUrl: 'https://www.google.com/calendar/event?eid=x' })),
    ).toContain('open_event');
  });

  it('keeps the filter in the address, dropping what it can not take', () => {
    const filter = filterFromSearch(
      new URLSearchParams(
        'link=L1&state=attention&from=2026-12-01&to=nope&section=other&q=report&tag=T',
      ),
    );
    expect(filter).toEqual({
      link: 'L1',
      state: 'attention',
      from: '2026-12-01',
      q: 'report',
      tag: 'T',
    });
    expect(filterFromSearch(new URLSearchParams('state=exploded'))).toEqual({});
    expect(searchFromFilter(filter).toString()).toBe(
      'link=L1&tag=T&state=attention&from=2026-12-01&q=report',
    );
    expect(filterFromSearch(searchFromFilter(filter))).toEqual(filter);
  });

  it('folds a run summary into the counts the history line says', () => {
    expect(
      historyCounts({
        eventsCreated: 3,
        eventsUpdated: 1,
        eventsDeleted: 1,
        tasksCreated: 2,
        tasksChanged: 1,
        tasksTrashed: 0,
        eventsRefused: 1,
        tasksRefused: 0,
        titles: ['A'],
      }),
    ).toEqual({ created: 3, deleted: 1, changed: 2, imported: 2, trashed: 0, refused: 1 });
    expect(historyCounts(null)).toEqual({
      created: 0,
      deleted: 0,
      changed: 0,
      imported: 0,
      trashed: 0,
      refused: 0,
    });
    expect(historyCounts({ eventsCreated: 'many' }).created).toBe(0);
  });
});

describe('Sync Manager mass actions (PL-134, part 2b)', () => {
  it('applies hide to shown events and the rest to synced tasks only', () => {
    const task = fakeRow();
    const shown = fakeRow({ section: 'calendar', taskId: null, state: 'shown' });
    const skipped = fakeRow({ section: 'calendar', taskId: null, state: 'skipped' });
    expect(actionApplies('leave_out', task)).toBe(true);
    expect(actionApplies('delete', task)).toBe(true);
    expect(actionApplies('hide', task)).toBe(false);
    expect(actionApplies('hide', shown)).toBe(true);
    expect(actionApplies('retag', shown)).toBe(false);
    expect(actionApplies('hide', skipped)).toBe(false);
    expect(actionApplies('add', task)).toBe(false);
  });

  it('targets the chosen rows, or every row of the filter', () => {
    expect(massTarget(new Set(['a', 'b']), false, { link: 'l' })).toEqual({ ids: ['a', 'b'] });
    expect(massTarget(new Set(['a']), true, { link: 'l' })).toEqual({ filter: { link: 'l' } });
  });

  it("counts the filter's rows by its state and section", () => {
    const counts = { synced: 4, waiting: 1, left_out: 2, shown: 3, skipped: 5 };
    expect(matchingCount(counts, {})).toBe(15);
    expect(matchingCount(counts, { state: 'waiting' })).toBe(1);
    expect(matchingCount(counts, { section: 'calendar' })).toBe(8);
    expect(matchingCount(counts, { section: 'synced' })).toBe(7);
  });
});
