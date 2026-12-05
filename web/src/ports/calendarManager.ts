// The calendar Sync Manager's routes (spec: PL-134, Sync Manager): every synced task and
// calendar-only event across the person's calendars, actions on one row, pause and Allow once, and
// the sync history with Undo. The server does the work; the next run of a calendar does the writing.

import type { CalendarLinkInfo, CalendarResult } from './calendars.ts';

/** Synced tasks, or events only on the calendar (shown beside the tasks, or skipped by the sync). */
export type ManagerSection = 'synced' | 'calendar';

/** A row's state. `shown` and `skipped` are calendar rows; the rest are synced tasks. */
export type ManagerState = 'synced' | 'waiting' | 'left_out' | 'attention' | 'shown' | 'skipped';

export const MANAGER_STATES: readonly ManagerState[] = [
  'synced',
  'waiting',
  'left_out',
  'attention',
  'shown',
  'skipped',
];

/** One row of the manager. */
export interface ManagerItem {
  /** Opaque: names its calendar and its task or event. Actions take it. */
  id: string;
  section: ManagerSection;
  linkId: string;
  /** The calendar's name. */
  calendar: string;
  taskId: string | null;
  eventId: string | null;
  title: string;
  tagId: string | null;
  listId: string | null;
  /** The task's date or the event's start as written: `2026-12-04` or `2026-12-04T09:00`. */
  date: string | null;
  state: ManagerState;
  /**
   * For `attention`: `refused`, `repeat_unsupported` or `ambiguous_series`. For `skipped`: `skipped`
   * (by the person), `in_the_past`, `not_imported`, `unpaired`, `other_server` or a kind the
   * calendar keeps to itself (`not_organizer`, `birthday`, `out_of_office`, ...).
   */
  reason: string | null;
  /** For `ambiguous_series`: the row ids of the events that could be the task's own, for Pair again. */
  candidates?: string[] | null;
  /** The event's page on Google Calendar, or null (no event yet, or a CalDAV calendar). */
  eventUrl?: string | null;
}

/** What the manager shows. Every part is optional; days are `YYYY-MM-DD`. */
export interface ManagerFilter {
  link?: string;
  tag?: string;
  list?: string;
  state?: ManagerState;
  from?: string;
  to?: string;
  q?: string;
  section?: ManagerSection;
}

/** A page of rows, the cursor of the next (null at the end), and each state's count under the rest of the filter. */
export interface ManagerPage {
  items: ManagerItem[];
  next: string | null;
  counts: Partial<Record<ManagerState, number>>;
}

/**
 * An action on one row. Tasks: `leave_out`, `include` (sync again), `unpair`, `retry`, `pair`
 * (with the chosen event's row id). Skipped events: `import`, `skip`.
 */
export type ItemActionName =
  'leave_out' | 'include' | 'unpair' | 'retry' | 'pair' | 'import' | 'skip';

/** One entry of the sync history: a run, or an action (Clean up, a mass action, an Undo). */
export interface HistoryEntry {
  id: string;
  batchId: string;
  linkId: string;
  calendar: string;
  /** `run` or `action`. */
  kind: string;
  /** A run's `run` or `guard`; an action's name (`delete`, `retag`, `cleanup`, `undo`, ...). */
  action: string;
  /** Counts and up to 20 titles; the keys depend on the kind (see `historyCounts`). */
  summary: Record<string, unknown> | null;
  canUndo: boolean;
  /** ISO instant. */
  at: string;
}

export interface HistoryPage {
  entries: HistoryEntry[];
  next: string | null;
}

/** An Undo done: what was put back, and what wasn't (edited since, or refused). */
export interface UndoResult {
  batchId: string | null;
  undone: number;
  notUndone: number;
}

/** The manager's routes (servers with `CALENDAR_SYNC` on). Refusals come back as the server's fixed code. */
export interface CalendarManagerApi {
  items(filter: ManagerFilter, cursor?: string | null): Promise<ManagerPage>;
  act(
    id: string,
    action: ItemActionName,
    eventId?: string,
  ): Promise<CalendarResult<CalendarLinkInfo>>;
  pause(linkId: string): Promise<CalendarResult<CalendarLinkInfo>>;
  resume(linkId: string): Promise<CalendarResult<CalendarLinkInfo>>;
  /** Allow once: resume a calendar the delete guard paused, and let its next run delete. */
  allowDeletes(linkId: string): Promise<CalendarResult<CalendarLinkInfo>>;
  /** Newest first, every calendar or one. */
  history(linkId: string | null, cursor?: string | null): Promise<HistoryPage>;
  undo(batchId: string): Promise<CalendarResult<UndoResult>>;
}
