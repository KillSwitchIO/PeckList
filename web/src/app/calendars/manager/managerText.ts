// The Sync Manager's words (spec: PL-134 batch rule, problems in plain words): states, reasons,
// row actions, refusals, dates and the history's counts. The server's codes are fixed; its message
// text is never shown.

import { datePart, timePart } from '../../../core/dates.ts';
import type { HistoryEntry, ManagerItem, ManagerState } from '../../../ports/calendarManager.ts';
import { formatDay, formatTime } from '../../format.ts';
import { t, type MessageKey } from '../../i18n/i18n.ts';
import { historyCounts, type RowAction } from './model.ts';

export function stateText(state: ManagerState): string {
  return t(`calendars.manager.state.${state}` as MessageKey);
}

const REASONS = new Set([
  'refused',
  'repeat_unsupported',
  'ambiguous_series',
  'skipped',
  'in_the_past',
  'not_imported',
  'unpaired',
  'other_server',
  'not_organizer',
  'birthday',
  'out_of_office',
  'focus_time',
  'working_location',
  'from_gmail',
  'other_kind',
]);

/** Why a row needs attention or was skipped, or null. An unknown code reads as not imported. */
export function reasonText(item: Pick<ManagerItem, 'reason' | 'calendar'>): string | null {
  if (!item.reason) return null;
  const known = REASONS.has(item.reason) ? item.reason : 'not_imported';
  return t(`calendars.manager.reason.${known}` as MessageKey, { calendar: item.calendar });
}

export function actionText(action: RowAction): string {
  return t(`calendars.manager.action.${action}` as MessageKey);
}

/** A refusal of a row action or Undo, in words. */
export function managerProblemText(code: string): string {
  switch (code) {
    case 'left_out':
    case 'not_paired':
    case 'already_paired':
    case 'not_importable':
    case 'invalid_event':
    case 'cannot_undo':
    case 'not_guarded':
      return t(`calendars.manager.problem.${code}` as MessageKey);
    case 'calendar_not_found':
      return t('calendars.manager.problem.gone');
    default:
      return t('calendars.manager.problem.other');
  }
}

/** A row's date as the app writes dates: "Dec 8" or "Dec 8, 10:00". */
export function rowDate(date: string | null, today: string): string {
  if (!date) return '';
  const day = datePart(date);
  const time = timePart(date);
  const dayText = formatDay(day, today);
  return time ? `${dayText}, ${formatTime(time)}` : dayText;
}

/** A run's changes as the history line says them: "3 created, 1 deleted, 2 changed". */
export function runCountsText(summary: Record<string, unknown> | null): string {
  const counts = historyCounts(summary);
  const parts = (
    [
      ['created', counts.created],
      ['imported', counts.imported],
      ['changed', counts.changed],
      ['deleted', counts.deleted],
      ['trashed', counts.trashed],
      ['refused', counts.refused],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([key, count]) => t(`calendars.manager.history.${key}` as MessageKey, { count }));
  return parts.length === 0 ? t('calendars.manager.history.noChanges') : parts.join(', ');
}

const number = (summary: Record<string, unknown> | null, key: string): number => {
  const value = summary?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
};

/** One history entry's headline: what happened. */
export function entryTitle(entry: HistoryEntry): string {
  if (entry.kind === 'run')
    return entry.action === 'guard'
      ? t('calendars.manager.history.guard')
      : t('calendars.manager.history.run');
  return t('calendars.manager.history.action', { action: entry.action });
}

/** One history entry's counts, in words. */
export function entryCounts(entry: HistoryEntry): string {
  if (entry.kind === 'run') return runCountsText(entry.summary);
  if (entry.action === 'cleanup')
    return t('calendars.manager.history.cleanupCounts', {
      deleted: number(entry.summary, 'deleted'),
    });
  if (entry.action === 'undo')
    return t('calendars.manager.history.undoCounts', { undone: number(entry.summary, 'undone') });
  return t('calendars.manager.history.actionCounts', { changed: number(entry.summary, 'changed') });
}

/** What a row with no title says instead. */
export function untitled(item: Pick<ManagerItem, 'taskId'>): string {
  return item.taskId ? t('task.untitled') : t('calendars.event.untitled');
}
