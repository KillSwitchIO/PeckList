import { eventKey } from '../core/calendarEvents.ts';
import type {
  CalendarAccountInfo,
  CalendarAccounts,
  CalendarLinkInfo,
  CalendarResult,
  CalendarsApi,
  ShownEvent,
} from '../ports/calendars.ts';
import type {
  CalendarManagerApi,
  CalendarDeleteCount,
  CalendarReview,
  CleanupCount,
  HistoryEntry,
  HistoryPage,
  ItemActionName,
  ManagerFilter,
  ManagerItem,
  ManagerPage,
  ManagerState,
  MassAction,
  MassAnswer,
  MassPreview,
  UndoResult,
} from '../ports/calendarManager.ts';
import { actionApplies } from '../app/calendars/manager/model.ts';
import { SyncFailure } from '../ports/sync.ts';

/** A calendar as the fake server would find it on connecting. */
export function fakeLink(over: Partial<CalendarLinkInfo> = {}): CalendarLinkInfo {
  return {
    id: 'link-home',
    name: 'Home',
    color: '#3366cc',
    readOnly: false,
    mode: 'off',
    tagId: null,
    listId: null,
    madeByPeckList: false,
    syncedAt: null,
    problem: null,
    nextAttempt: null,
    syncing: false,
    ...over,
  };
}

/** A shown event on `day` (a floating time, so it shows as written in any zone). */
export function fakeEvent(day: string, over: Partial<ShownEvent> = {}): ShownEvent {
  return {
    id: 'ev-dentist',
    linkId: 'link-home',
    occurrence: day,
    title: 'Dentist',
    notes: 'Bring the referral letter.',
    start: `${day}T10:00`,
    end: `${day}T10:45`,
    allDay: false,
    timeZone: null,
    recurring: false,
    editable: true,
    color: '#3366cc',
    ...over,
  };
}

/**
 * `/api/calendars` in memory (PL-134): the accounts connected, the events of shown calendars, and
 * what was asked of it, so a test reads what the server heard.
 */
export class FakeCalendars implements CalendarsApi {
  accounts: CalendarAccountInfo[] = [];
  /** The shown calendars' events the server has. */
  shown: ShownEvent[] = [];
  /** What a CalDAV connect finds on the server. */
  discoverable: CalendarLinkInfo[] = [fakeLink()];
  /** The next connect is refused with this code. */
  refuseConnect: string | null = null;
  /** Each change asked for, in order (never a password). */
  readonly calls: string[] = [];
  /** Event fetches asked for, as `from..to`. */
  readonly fetches: string[] = [];
  /** The kinds the server can connect: add `google` for a server with a Google client. */
  providers = ['caldav'];
  /** No answer: as an unreachable server. */
  offline = false;
  /** Sync now answers 429 after this many. */
  syncsAllowed = Infinity;
  /** What the import preview counts, or refuses with when a string. */
  previewCount: number | string = 0;
  /** Preview answers held until this resolves, as a calendar slow to list. */
  previewWait: Promise<void> | null = null;
  private hidden = new Set<string>();
  private made = 0;
  /** The Sync Manager's routes: absent unless a test sets `new FakeCalendarManager(calendars)`. */
  manager?: FakeCalendarManager;

  private check() {
    if (this.offline) throw new SyncFailure('offline', 'offline');
  }

  /** One calendar by id (the manager's fake reads and changes them). */
  link(id: string): CalendarLinkInfo | undefined {
    return this.accounts.flatMap((account) => account.calendars).find((each) => each.id === id);
  }

  replace(link: CalendarLinkInfo) {
    this.accounts = this.accounts.map((account) => ({
      ...account,
      calendars: account.calendars.map((each) => (each.id === link.id ? link : each)),
    }));
  }

  /** Runs asked for stay "syncing" until this many more lists have been read, as a slow first sync. */
  listsPerRun = 1;
  /** How many times the list was read. */
  lists = 0;
  private runReads = new Map<string, number>();

  /** A run asked for: the server answers at once with the link syncing, and finishes it later. */
  private queue(link: CalendarLinkInfo): CalendarLinkInfo {
    this.runReads.set(link.id, this.listsPerRun);
    return { ...link, syncing: true };
  }

  /** Each list read brings queued runs nearer their end; an ended run has synced now. */
  private advanceRuns() {
    for (const [id, left] of this.runReads) {
      const link = this.link(id);
      if (!link) continue;
      if (left > 1) {
        this.runReads.set(id, left - 1);
        continue;
      }
      this.runReads.delete(id);
      this.replace({ ...link, syncing: false, syncedAt: new Date().toISOString() });
    }
  }

  list(): Promise<CalendarAccounts> {
    this.check();
    this.lists += 1;
    this.advanceRuns();
    return Promise.resolve({
      accounts: structuredClone(this.accounts),
      providers: [...this.providers],
    });
  }

  connectCalDav(input: {
    serverUrl: string;
    username: string;
    password: string;
  }): Promise<CalendarResult<CalendarAccountInfo>> {
    this.check();
    this.calls.push(
      `connect ${input.serverUrl} ${input.username} ${input.password ? 'with-password' : ''}`,
    );
    if (this.refuseConnect) return Promise.resolve({ ok: false, code: this.refuseConnect });
    this.made += 1;
    const account: CalendarAccountInfo = {
      id: `acc-${this.made}`,
      provider: 'caldav',
      name: input.username,
      serverUrl: input.serverUrl,
      username: input.username,
      status: 'ok',
      problem: null,
      canCreateCalendar: true,
      calendars: this.discoverable.map((each) => ({ ...each, id: `${each.id}-${this.made}` })),
    };
    this.accounts.push(account);
    return Promise.resolve({ ok: true, value: structuredClone(account) });
  }

  disconnect(accountId: string): Promise<void> {
    this.check();
    this.calls.push(`disconnect ${accountId}`);
    this.accounts = this.accounts.filter((each) => each.id !== accountId);
    return Promise.resolve();
  }

  setMode(
    linkId: string,
    input: {
      mode: CalendarLinkInfo['mode'];
      tagId?: string;
      listId?: string;
      leaveOut?: string[];
      skip?: string[];
    },
  ): Promise<CalendarResult<CalendarLinkInfo>> {
    this.check();
    this.calls.push(
      `mode ${linkId} ${input.mode}${input.tagId ? ` tag:${input.tagId}` : ''}${input.listId ? ` list:${input.listId}` : ''}` +
        `${input.leaveOut?.length ? ` leaveOut:${input.leaveOut.join(',')}` : ''}` +
        `${input.skip?.length ? ` skip:${input.skip.join(',')}` : ''}`,
    );
    const link = this.link(linkId);
    if (!link) return Promise.resolve({ ok: false, code: 'calendar_not_found' });
    if (input.mode === 'sync' && link.readOnly) {
      return Promise.resolve({ ok: false, code: 'calendar_read_only' });
    }
    const changed = {
      ...link,
      mode: input.mode,
      tagId: input.mode === 'sync' ? (input.tagId ?? null) : null,
      listId: input.mode === 'sync' ? (input.listId ?? null) : null,
    };
    const restart = changed.mode !== link.mode || changed.tagId !== link.tagId;
    const next = restart && changed.mode !== 'off' ? this.queue(changed) : changed;
    this.replace(next);
    return Promise.resolve({ ok: true, value: next });
  }

  createCalendar(
    accountId: string,
    input: { name: string; tagId: string; listId?: string },
  ): Promise<CalendarResult<CalendarLinkInfo>> {
    this.check();
    this.calls.push(`create ${accountId} ${input.name} tag:${input.tagId}`);
    const link = this.queue(
      fakeLink({
        id: `made-${input.name}`,
        name: input.name,
        mode: 'sync',
        tagId: input.tagId,
        madeByPeckList: true,
      }),
    );
    this.accounts = this.accounts.map((account) =>
      account.id === accountId ? { ...account, calendars: [...account.calendars, link] } : account,
    );
    return Promise.resolve({ ok: true, value: link });
  }

  syncNow(linkId: string): Promise<CalendarResult<CalendarLinkInfo>> {
    this.check();
    this.calls.push(`sync ${linkId}`);
    if (this.syncsAllowed <= 0)
      return Promise.resolve({ ok: false, code: 'too_many', retryAfter: 40 });
    this.syncsAllowed -= 1;
    const link = this.link(linkId);
    if (!link) return Promise.resolve({ ok: false, code: 'calendar_not_found' });
    const next = this.queue(link);
    this.replace(next);
    return Promise.resolve({ ok: true, value: next });
  }

  async importPreview(linkId: string): Promise<CalendarResult<number>> {
    this.check();
    this.calls.push(`preview ${linkId}`);
    if (this.previewWait) await this.previewWait;
    return typeof this.previewCount === 'string'
      ? { ok: false, code: this.previewCount }
      : { ok: true, value: this.previewCount };
  }

  events(from: string, to: string): Promise<ShownEvent[]> {
    this.check();
    this.fetches.push(`${from}..${to}`);
    return Promise.resolve(
      this.shown.filter(
        (each) =>
          each.occurrence >= from &&
          each.occurrence <= to &&
          !this.hidden.has(eventKey(each)) &&
          !this.hidden.has(`${each.id}|*`),
      ),
    );
  }

  editEvent(
    id: string,
    edit: { title?: string; notes?: string; start?: string; end?: string; timeZone?: string },
  ): Promise<CalendarResult<ShownEvent>> {
    this.check();
    this.calls.push(`edit ${id} ${JSON.stringify(edit)}`);
    const found = this.shown.find((each) => each.id === id);
    if (!found) return Promise.resolve({ ok: false, code: 'calendar_not_found' });
    if (found.recurring)
      return Promise.resolve({ ok: false, code: 'calendar_recurring_read_only' });
    const next = { ...found, ...edit, occurrence: (edit.start ?? found.start).slice(0, 10) };
    this.shown = this.shown.map((each) => (each.id === id ? next : each));
    return Promise.resolve({ ok: true, value: next });
  }

  hide(id: string, occurrence: string | null, options?: { keepalive?: boolean }): Promise<void> {
    this.check();
    this.calls.push(`hide ${id} ${occurrence ?? 'all'}${options?.keepalive ? ' keepalive' : ''}`);
    this.hidden.add(occurrence ? `${id}|${occurrence}` : `${id}|*`);
    return Promise.resolve();
  }

  makeTask(id: string, occurrence: string | null): Promise<CalendarResult<{ taskId: string }>> {
    this.check();
    this.calls.push(`task ${id} ${occurrence ?? 'all'}`);
    this.hidden.add(occurrence ? `${id}|${occurrence}` : `${id}|*`);
    return Promise.resolve({ ok: true, value: { taskId: 'TASK-FROM-EVENT' } });
  }
}

/** A synced task's row, as the manager's fake server lists it. */
export function fakeRow(over: Partial<ManagerItem> = {}): ManagerItem {
  return {
    id: 'row-task-1',
    section: 'synced',
    linkId: 'link-home',
    calendar: 'Home',
    taskId: 'T1',
    eventId: 'ev-1',
    title: 'Quarterly report',
    tagId: null,
    listId: null,
    date: '2026-12-08T10:00',
    state: 'synced',
    reason: null,
    ...over,
  };
}

const STATES: readonly ManagerState[] = [
  'synced',
  'waiting',
  'left_out',
  'attention',
  'shown',
  'skipped',
];

/**
 * The Sync Manager's routes in memory: rows filtered and paged as the server does, actions that
 * change a row's state the way the next run would show it, and each call kept in the calendars'
 * `calls`, so a test reads what the server heard.
 */
export class FakeCalendarManager implements CalendarManagerApi {
  rows: ManagerItem[] = [];
  entries: HistoryEntry[] = [];
  /** The filters the rows were read with, in order. */
  readonly reads: ManagerFilter[] = [];
  /** Rows per page. */
  pageSize = 100;
  /** A later page's read waits for this ("Show more" in flight). */
  nextPageWait: Promise<void> | null = null;
  /** The next row action is refused with this code. */
  refuseAct: string | null = null;
  /** What the next Undo answers. */
  undoAnswer: UndoResult = { batchId: 'undo-1', undone: 1, notUndone: 0 };
  /** Deletes a mass action's preview says it makes on the first calendar (default none). */
  previewDeletes = 0;
  /** The next mass action is refused as changed since its preview, with this many deletes. */
  changedDeletes: number | null = null;
  /** What the review answers (a code is a refusal). */
  reviewAnswer: CalendarReview | string = {
    create: [],
    createCount: 0,
    import: [],
    importCount: 0,
    skip: [],
    skipCount: 0,
    pairs: 0,
    past: 0,
  };
  /** What Clean up counts. */
  cleanupAnswer: CleanupCount = {
    events: 0,
    deleted: 0,
    failed: 0,
    keptFromCalendar: 0,
    keptMissing: 0,
    keptOthers: 0,
  };
  private batches = 0;
  /** What "Delete this calendar" counts (a code is a refusal, as the server's). */
  deleteAnswer: CalendarDeleteCount | string = { events: 0 };

  constructor(private readonly calendars: FakeCalendars) {}

  private matches(filter: ManagerFilter, row: ManagerItem, withState: boolean): boolean {
    const day = row.date?.slice(0, 10) ?? null;
    return (
      (!filter.link || row.linkId === filter.link) &&
      (!filter.section || row.section === filter.section) &&
      (!filter.tag || row.tagId === filter.tag) &&
      (!filter.list || row.listId === filter.list) &&
      (!filter.from || (day !== null && day >= filter.from)) &&
      (!filter.to || (day !== null && day <= filter.to)) &&
      (!filter.q || row.title.toLowerCase().includes(filter.q.toLowerCase())) &&
      (!withState || !filter.state || row.state === filter.state)
    );
  }

  async items(filter: ManagerFilter, cursor?: string | null): Promise<ManagerPage> {
    this.reads.push({ ...filter });
    if (cursor && this.nextPageWait) await this.nextPageWait;
    const rest = this.rows.filter((row) => this.matches(filter, row, false));
    const counts = Object.fromEntries(
      STATES.map((state) => [state, rest.filter((row) => row.state === state).length]),
    );
    const shown = rest.filter((row) => this.matches(filter, row, true));
    const start = cursor ? Number(cursor) : 0;
    const page = shown.slice(start, start + this.pageSize);
    const next = start + page.length < shown.length ? String(start + page.length) : null;
    return { items: structuredClone(page), next, counts };
  }

  act(
    id: string,
    action: ItemActionName,
    eventId?: string,
  ): Promise<CalendarResult<CalendarLinkInfo>> {
    this.calendars.calls.push(`act ${id} ${action}${eventId ? ` ${eventId}` : ''}`);
    if (this.refuseAct) {
      const code = this.refuseAct;
      this.refuseAct = null;
      return Promise.resolve({ ok: false, code });
    }
    const row = this.rows.find((each) => each.id === id);
    if (!row) return Promise.resolve({ ok: false, code: 'calendar_not_found' });
    const next: Partial<ManagerItem> =
      action === 'leave_out' || action === 'unpair'
        ? { state: 'left_out', reason: null }
        : action === 'include' || action === 'retry'
          ? { state: 'waiting', reason: null }
          : action === 'pair'
            ? { state: 'synced', reason: null, candidates: null }
            : action === 'skip'
              ? { reason: 'skipped' }
              : {};
    this.rows = this.rows.map((each) => (each.id === id ? { ...each, ...next } : each));
    const link = this.calendars.link(row.linkId);
    return Promise.resolve(
      link ? { ok: true, value: link } : { ok: false, code: 'calendar_not_found' },
    );
  }

  private pauseChange(linkId: string, call: string, change: Partial<CalendarLinkInfo>) {
    this.calendars.calls.push(`${call} ${linkId}`);
    const link = this.calendars.link(linkId);
    if (!link) return Promise.resolve({ ok: false as const, code: 'calendar_not_found' });
    const next = { ...link, ...change };
    this.calendars.replace(next);
    return Promise.resolve({ ok: true as const, value: next });
  }

  pause(linkId: string): Promise<CalendarResult<CalendarLinkInfo>> {
    return this.pauseChange(linkId, 'pause', {
      pausedAt: new Date().toISOString(),
      pauseReason: 'person',
    });
  }

  resume(linkId: string): Promise<CalendarResult<CalendarLinkInfo>> {
    return this.pauseChange(linkId, 'resume', {
      pausedAt: null,
      pauseReason: null,
      guardEvents: null,
      guardTasks: null,
    });
  }

  allowDeletes(linkId: string): Promise<CalendarResult<CalendarLinkInfo>> {
    return this.pauseChange(linkId, 'allow', {
      pausedAt: null,
      pauseReason: null,
      guardEvents: null,
      guardTasks: null,
    });
  }

  history(linkId: string | null, cursor?: string | null): Promise<HistoryPage> {
    const all = this.entries.filter((entry) => !linkId || entry.linkId === linkId);
    const start = cursor ? Number(cursor) : 0;
    const page = all.slice(start, start + 50);
    return Promise.resolve({
      entries: structuredClone(page),
      next: start + page.length < all.length ? String(start + page.length) : null,
    });
  }

  /** The rows a mass action takes, as the server picks them. */
  private targeted(action: MassAction): ManagerItem[] {
    const target = action.target;
    if (!target) return [];
    return 'ids' in target
      ? this.rows.filter((row) => target.ids.includes(row.id))
      : this.rows.filter((row) => this.matches(target.filter, row, true));
  }

  private previewOf(action: MassAction, deletes: number): MassPreview {
    const rows = this.targeted(action);
    const changes =
      action.action === 'add' ? 1 : rows.filter((row) => actionApplies(action.action, row)).length;
    const first = this.calendars.link(rows[0]?.linkId ?? action.linkId ?? '');
    return {
      changes,
      skipped: rows.length - (action.action === 'add' ? rows.length : changes),
      deleteCount: deletes,
      calendars:
        first && deletes > 0
          ? [{ linkId: first.id, calendar: first.name, deletes, creates: 0 }]
          : [],
      tagUnsynced: false,
    };
  }

  private describe(action: MassAction): string {
    const target = action.target;
    const rows = !target ? '' : 'ids' in target ? ` ${target.ids.join(',')}` : ' all';
    return (
      `mass ${action.action}${rows}` +
      `${action.tagId ? ` tag:${action.tagId}` : ''}` +
      `${action.listId ? ` list:${action.listId}` : ''}` +
      `${action.linkId ? ` link:${action.linkId}` : ''}`
    );
  }

  preview(action: MassAction): Promise<CalendarResult<MassPreview>> {
    this.calendars.calls.push(`preview ${this.describe(action).slice(5)}`);
    return Promise.resolve({ ok: true, value: this.previewOf(action, this.previewDeletes) });
  }

  run(action: MassAction): Promise<MassAnswer> {
    this.calendars.calls.push(`${this.describe(action)} expect:${action.expectedDeletes ?? '-'}`);
    if (this.changedDeletes !== null) {
      const deletes = this.changedDeletes;
      this.changedDeletes = null;
      this.previewDeletes = deletes;
      return Promise.resolve({
        ok: false,
        code: 'changed_since_preview',
        preview: this.previewOf(action, deletes),
      });
    }
    const rows = this.targeted(action).filter((row) => actionApplies(action.action, row));
    const ids = new Set(rows.map((row) => row.id));
    const change: Partial<ManagerItem> | null =
      action.action === 'leave_out'
        ? { state: 'left_out' }
        : action.action === 'retag'
          ? { tagId: action.tagId ?? null }
          : action.action === 'move'
            ? { listId: action.listId ?? null }
            : null;
    this.rows = change
      ? this.rows.map((row) => (ids.has(row.id) ? { ...row, ...change } : row))
      : this.rows.filter((row) => !ids.has(row.id));
    const batchId = rows.length > 0 ? `mass-${++this.batches}` : null;
    if (batchId)
      this.entries = [
        {
          id: batchId,
          batchId,
          linkId: rows[0]?.linkId ?? '',
          calendar: rows[0]?.calendar ?? '',
          kind: 'action',
          action: action.action,
          summary: { tasksChanged: rows.length },
          canUndo: true,
          at: new Date().toISOString(),
        },
        ...this.entries,
      ];
    return Promise.resolve({
      ok: true,
      value: {
        batchId,
        changed: rows.length,
        refused: 0,
        skipped: this.targeted(action).length - rows.length,
        deleteCount: action.expectedDeletes ?? 0,
      },
    });
  }

  review(linkId: string, tagId: string, listId?: string): Promise<CalendarResult<CalendarReview>> {
    this.calendars.calls.push(`review ${linkId} tag:${tagId}${listId ? ` list:${listId}` : ''}`);
    const answer = this.reviewAnswer;
    return Promise.resolve(
      typeof answer === 'string'
        ? { ok: false, code: answer }
        : { ok: true, value: structuredClone(answer) },
    );
  }

  cleanupCount(linkId: string): Promise<CalendarResult<CleanupCount>> {
    this.calendars.calls.push(`cleanupCount ${linkId}`);
    return Promise.resolve({ ok: true, value: { ...this.cleanupAnswer } });
  }

  cleanup(linkId: string): Promise<CalendarResult<CalendarLinkInfo>> {
    this.calendars.calls.push(`cleanup ${linkId}`);
    const link = this.calendars.link(linkId);
    if (!link) return Promise.resolve({ ok: false, code: 'calendar_not_found' });
    const next = { ...link, mode: 'off' as const, tagId: null, listId: null };
    this.calendars.replace(next);
    return Promise.resolve({ ok: true, value: next });
  }

  deleteCount(linkId: string): Promise<CalendarResult<CalendarDeleteCount>> {
    this.calendars.calls.push(`deleteCount ${linkId}`);
    const answer = this.deleteAnswer;
    return Promise.resolve(
      typeof answer === 'string' ? { ok: false, code: answer } : { ok: true, value: { ...answer } },
    );
  }

  /** The link leaves its account, as the server forgets it. */
  private forget(linkId: string) {
    this.calendars.accounts = this.calendars.accounts.map((account) => ({
      ...account,
      calendars: account.calendars.filter((link) => link.id !== linkId),
    }));
    this.rows = this.rows.filter((row) => row.linkId !== linkId);
  }

  deleteCalendar(linkId: string): Promise<CalendarResult<null>> {
    this.calendars.calls.push(`deleteCalendar ${linkId}`);
    const link = this.calendars.link(linkId);
    if (!link) return Promise.resolve({ ok: false, code: 'calendar_not_found' });
    if (!link.madeByPeckList) return Promise.resolve({ ok: false, code: 'calendar_not_made' });
    this.forget(linkId);
    return Promise.resolve({ ok: true, value: null });
  }

  remove(linkId: string): Promise<CalendarResult<null>> {
    this.calendars.calls.push(`remove ${linkId}`);
    const link = this.calendars.link(linkId);
    if (!link) return Promise.resolve({ ok: false, code: 'calendar_not_found' });
    if (link.pauseReason !== 'calendar_gone')
      return Promise.resolve({ ok: false, code: 'calendar_not_gone' });
    this.forget(linkId);
    return Promise.resolve({ ok: true, value: null });
  }

  undo(batchId: string): Promise<CalendarResult<UndoResult>> {
    this.calendars.calls.push(`undo ${batchId}`);
    const entry = this.entries.find((each) => each.batchId === batchId && each.canUndo);
    if (!entry) return Promise.resolve({ ok: false, code: 'cannot_undo' });
    this.entries = this.entries.map((each) =>
      each.batchId === batchId ? { ...each, canUndo: false } : each,
    );
    return Promise.resolve({ ok: true, value: this.undoAnswer });
  }
}
