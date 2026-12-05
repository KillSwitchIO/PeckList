// What the Sync Manager shows and offers for each row (spec: PL-134, Sync Manager), kept apart
// from the components so it is tested on its own: the filter in the page's address, the actions a
// row gets, and the event links it may open.

import {
  MANAGER_STATES,
  type ManagerFilter,
  type ManagerItem,
  type ManagerState,
  type MassActionName,
  type MassTarget,
} from '../../../ports/calendarManager.ts';

/** Where the manager lives (spec: Settings > Calendars, "Manage synced tasks"). */
export const MANAGER_PATH = '/settings/calendars/manage';

/** The manager filtered to one calendar. */
export const managerPathFor = (linkId: string) =>
  `${MANAGER_PATH}?link=${encodeURIComponent(linkId)}`;

/** What a row's menu (desktop) or sheet (phone) can do. */
export type RowAction =
  | 'open_task'
  | 'open_event'
  | 'pair'
  | 'retry'
  | 'unpair'
  | 'leave_out'
  | 'include'
  | 'import'
  | 'skip';

/** Event reasons a skipped event can still be imported for (the server refuses the rest). */
const IMPORTABLE = new Set(['skipped', 'not_imported', 'in_the_past']);

/**
 * The actions a row offers, in the order they are listed: opening first, then the fix its state
 * asks for, then the rest. Nothing is offered that the server would refuse for the row.
 */
export function rowActions(item: ManagerItem): RowAction[] {
  const actions: RowAction[] = [];
  if (item.taskId) actions.push('open_task');
  if (safeEventUrl(item.eventUrl)) actions.push('open_event');
  if (item.section === 'calendar') {
    if (item.state === 'skipped' && item.reason && IMPORTABLE.has(item.reason)) {
      actions.push('import');
      if (item.reason === 'not_imported') actions.push('skip');
    }
    return actions;
  }
  switch (item.state) {
    case 'synced':
      actions.push('unpair', 'leave_out');
      break;
    case 'waiting':
      actions.push('leave_out');
      break;
    case 'left_out':
      actions.push('include');
      break;
    case 'attention':
      if (item.reason === 'ambiguous_series' && (item.candidates?.length ?? 0) > 0)
        actions.push('pair');
      else actions.push('retry');
      if (item.eventId) actions.push('unpair');
      actions.push('leave_out');
      break;
    default:
      break;
  }
  return actions;
}

/** The one action shown on the row itself, beside its title, when its state asks for one (mockup). */
export function inlineAction(item: ManagerItem): RowAction | null {
  const actions = rowActions(item);
  if (item.state === 'attention')
    return actions.find((each) => each === 'pair' || each === 'retry') ?? null;
  if (item.state === 'skipped' && actions.includes('import')) return 'import';
  return null;
}

/**
 * The event's page on Google Calendar, when it is one: https on Google Calendar's own hosts, no
 * user or port. The server checks the same before sending it; this is the client's own check.
 */
export function safeEventUrl(url: string | null | undefined): string | null {
  if (!url || url.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.username || parsed.password)
    return null;
  const calendarPath = parsed.pathname === '/calendar' || parsed.pathname.startsWith('/calendar/');
  const allowed =
    parsed.hostname === 'calendar.google.com' ||
    (parsed.hostname === 'www.google.com' && calendarPath);
  return allowed ? parsed.href : null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The filter the page's address names (`?link=...&state=...`); anything it can't take is left out. */
export function filterFromSearch(search: URLSearchParams): ManagerFilter {
  const filter: ManagerFilter = {};
  const text = (key: string) => {
    const value = search.get(key);
    return value === null || value === '' ? undefined : value.slice(0, 200);
  };
  const link = text('link');
  const tag = text('tag');
  const list = text('list');
  const q = text('q');
  const state = text('state');
  const section = text('section');
  const from = text('from');
  const to = text('to');
  if (link) filter.link = link;
  if (tag) filter.tag = tag;
  if (list) filter.list = list;
  if (q) filter.q = q;
  if (state && (MANAGER_STATES as readonly string[]).includes(state))
    filter.state = state as ManagerState;
  if (section === 'synced' || section === 'calendar') filter.section = section;
  if (from && DAY.test(from)) filter.from = from;
  if (to && DAY.test(to)) filter.to = to;
  return filter;
}

/** The address's query for a filter, in a fixed order so the same filter is the same address. */
export function searchFromFilter(filter: ManagerFilter): URLSearchParams {
  const search = new URLSearchParams();
  for (const key of ['link', 'tag', 'list', 'state', 'section', 'from', 'to', 'q'] as const) {
    const value = filter[key];
    if (value) search.set(key, value);
  }
  return search;
}

/** The rows of each section, in the order the server sent them. */
export function bySection(items: readonly ManagerItem[]): {
  synced: ManagerItem[];
  calendar: ManagerItem[];
} {
  return {
    synced: items.filter((item) => item.section === 'synced'),
    calendar: items.filter((item) => item.section === 'calendar'),
  };
}

/** A run's or an action's counts, as one line names them; zeros left out. */
export interface HistoryCounts {
  created: number;
  deleted: number;
  changed: number;
  imported: number;
  trashed: number;
  refused: number;
}

const count = (summary: Record<string, unknown> | null, key: string): number => {
  const value = summary?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
};

/** The counts of a run's entry, folded the way the history line says them. */
export function historyCounts(summary: Record<string, unknown> | null): HistoryCounts {
  return {
    created: count(summary, 'eventsCreated'),
    deleted: count(summary, 'eventsDeleted'),
    changed: count(summary, 'eventsUpdated') + count(summary, 'tasksChanged'),
    imported: count(summary, 'tasksCreated'),
    trashed: count(summary, 'tasksTrashed'),
    refused: count(summary, 'eventsRefused') + count(summary, 'tasksRefused'),
  };
}

/** A history summary's titles (at most 20, as the server keeps them). */
export function historyTitles(summary: Record<string, unknown> | null): string[] {
  const titles = summary?.titles;
  return Array.isArray(titles)
    ? titles.filter((each): each is string => typeof each === 'string')
    : [];
}

/** The mass actions on chosen rows, in the bulk bar's order (Add stands apart, in the header). */
export const BULK_ACTIONS = [
  'retag',
  'remove',
  'leave_out',
  'move',
  'complete',
  'hide',
  'delete',
] as const satisfies readonly MassActionName[];

/** Whether a mass action applies to a row: hide to shown events, the rest to synced tasks. */
export function actionApplies(action: MassActionName, item: ManagerItem): boolean {
  if (action === 'hide') return item.state === 'shown';
  if (action === 'add') return false;
  return item.section === 'synced' && item.taskId !== null;
}

/** The rows a mass action takes: every row the filter matches, or the chosen ones. */
export function massTarget(
  selected: ReadonlySet<string>,
  all: boolean,
  filter: ManagerFilter,
): MassTarget {
  return all ? { filter } : { ids: [...selected] };
}

/** How many rows the filter matches, from the page's counts (only the picked state, when it picks one). */
export function matchingCount(
  counts: Partial<Record<ManagerState, number>>,
  filter: ManagerFilter,
): number {
  return MANAGER_STATES.filter((state) => !filter.state || state === filter.state)
    .filter(
      (state) =>
        !filter.section ||
        (filter.section === 'calendar') === (state === 'shown' || state === 'skipped'),
    )
    .reduce((sum, state) => sum + (counts[state] ?? 0), 0);
}
