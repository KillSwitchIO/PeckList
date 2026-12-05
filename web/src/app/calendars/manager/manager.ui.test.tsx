import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '../../../adapters/memory-storage.ts';
import { FakeCalendarManager, fakeLink, fakeRow } from '../../../test/fakeCalendars.ts';
import { FakeBackend } from '../../../test/fakeTransport.ts';
import { mockViewport, renderApp, testStore } from '../../../test/renderApp.tsx';
import { createSyncEngine } from '../../sync/syncEngine.ts';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  mockViewport('desktop');
});

const slow = { timeout: 10_000 };

/** Ben, signed in, with one CalDAV account whose calendars are given, and the manager's routes. */
function backendWith(
  links = [fakeLink({ mode: 'sync', tagId: null, syncedAt: new Date().toISOString() })],
) {
  const backend = new FakeBackend();
  backend.addAccount('ben', 'correct horse battery');
  backend.calendarSync = true;
  backend.calendars.accounts = [
    {
      id: 'acc-1',
      provider: 'caldav',
      name: 'ben@example.com',
      serverUrl: 'https://caldav.example.com/',
      username: 'ben@example.com',
      status: 'ok',
      problem: null,
      canCreateCalendar: false,
      calendars: links,
    },
  ];
  const manager = new FakeCalendarManager(backend.calendars);
  backend.calendars.manager = manager;
  return { backend, manager };
}

async function signedIn(backend: FakeBackend, path: string) {
  const store = testStore();
  const transport = backend.device();
  transport.session = 'ben';
  const sync = createSyncEngine({
    transport,
    workspace: store,
    storage: createMemoryStorage(),
    debounceMs: 60_000,
    intervalMs: 600_000,
  });
  return renderApp(path, store, sync);
}

describe('Calendar Sync Manager (PL-134, part 2a)', () => {
  it('opens from Settings > Calendars and lists synced tasks and calendar-only events under their headings', async () => {
    const { backend, manager } = backendWith();
    manager.rows = [
      fakeRow(),
      fakeRow({
        id: 'row-task-2',
        taskId: 'T2',
        eventId: null,
        title: 'Send invoices',
        state: 'waiting',
        date: '2026-12-09',
      }),
      fakeRow({ id: 'row-task-3', taskId: 'T3', title: 'Dentist', state: 'left_out' }),
      fakeRow({
        id: 'row-ev-1',
        section: 'calendar',
        taskId: null,
        eventId: 'ev-9',
        title: 'Board meeting',
        state: 'skipped',
        reason: 'not_organizer',
      }),
    ];
    await signedIn(backend, '/settings/calendars');
    await userEvent.click(await screen.findByRole('link', { name: /Manage synced tasks/ }, slow));

    expect(await screen.findByRole('heading', { name: 'Calendar sync' }, slow)).toBeInTheDocument();
    const synced = await screen.findByRole('table', { name: 'Synced tasks · 3' });
    expect(within(synced).getByText('Quarterly report')).toBeInTheDocument();
    expect(within(synced).getByRole('img', { name: 'Waiting' })).toBeInTheDocument();
    expect(within(synced).getByRole('img', { name: 'Left out' })).toBeInTheDocument();
    const calendar = screen.getByRole('table', { name: 'On the calendar only · 1' });
    expect(within(calendar).getByText('Board meeting')).toBeInTheDocument();
    expect(within(calendar).getByText('Not organised by you')).toBeInTheDocument();
    expect(screen.getByText('1 calendar in use')).toBeInTheDocument();
  });

  it('leaves a row out from its menu, and says what happens', async () => {
    const { backend, manager } = backendWith();
    manager.rows = [fakeRow()];
    await signedIn(backend, '/settings/calendars/manage');

    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Quarterly report' }, slow),
    );
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: /Open in Google Calendar/ })).toBeNull();
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Leave out/ }));

    expect(
      await screen.findByText('Left out. The task and its event both stay.'),
    ).toBeInTheDocument();
    expect(backend.calendars.calls).toContain('act row-task-1 leave_out');
    expect(await screen.findByRole('img', { name: 'Left out' })).toBeInTheDocument();
  });

  it('says a refusal in words', async () => {
    const { backend, manager } = backendWith();
    manager.rows = [fakeRow({ state: 'left_out' })];
    manager.refuseAct = 'left_out';
    await signedIn(backend, '/settings/calendars/manage');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Quarterly report' }, slow),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: /Sync again/ }));
    expect(await screen.findByText('Sync this task again first.')).toBeInTheDocument();
  });

  it('pairs a task again with the event picked from its candidates', async () => {
    const { backend, manager } = backendWith();
    manager.rows = [
      fakeRow({
        title: 'Team offsite',
        eventId: null,
        state: 'attention',
        reason: 'ambiguous_series',
        candidates: ['row-ev-a', 'row-ev-b'],
      }),
      fakeRow({
        id: 'row-ev-a',
        section: 'calendar',
        taskId: null,
        title: 'Team offsite',
        state: 'skipped',
        reason: 'unpaired',
        date: '2026-12-01',
      }),
      fakeRow({
        id: 'row-ev-b',
        section: 'calendar',
        taskId: null,
        title: 'Team offsite',
        state: 'skipped',
        reason: 'unpaired',
        date: '2026-12-15',
      }),
    ];
    await signedIn(backend, '/settings/calendars/manage');

    await userEvent.click(await screen.findByRole('button', { name: 'Pair again' }, slow));
    const dialog = await screen.findByRole('dialog', { name: 'Which event is Team offsite?' });
    const choices = within(dialog).getAllByRole('radio');
    expect(choices).toHaveLength(2);
    expect(within(dialog).getByRole('button', { name: 'Pair' })).toBeDisabled();
    await userEvent.click(choices[1]!);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Pair' }));

    await waitFor(() => expect(backend.calendars.calls).toContain('act row-task-1 pair row-ev-b'));
    expect(await screen.findByText('Done. Home picks it up on its next sync.')).toBeInTheDocument();
  });

  it('opens a Google event in a new tab without a way back, and only a Google Calendar address', async () => {
    const { backend, manager } = backendWith();
    manager.rows = [
      fakeRow({ eventUrl: 'https://www.google.com/calendar/event?eid=abc' }),
      fakeRow({
        id: 'row-task-2',
        taskId: 'T2',
        title: 'Phishy',
        eventUrl: 'https://evil.example/calendar/event',
      }),
    ];
    await signedIn(backend, '/settings/calendars/manage');

    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Quarterly report' }, slow),
    );
    const open = await screen.findByRole('menuitem', { name: /Open in Google Calendar/ });
    expect(open).toHaveAttribute('href', 'https://www.google.com/calendar/event?eid=abc');
    expect(open).toHaveAttribute('target', '_blank');
    expect(open.getAttribute('rel')).toContain('noopener');
    await userEvent.keyboard('{Escape}');

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Phishy' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: /Open in Google Calendar/ })).toBeNull();
    expect(document.querySelector('a[href*="evil.example"]')).toBeNull();
  });

  it('shows a calendar the delete guard paused, and allows its deletes once', async () => {
    const { backend, manager } = backendWith([
      fakeLink({
        mode: 'sync',
        pausedAt: new Date().toISOString(),
        pauseReason: 'delete_guard',
        guardEvents: 38,
        guardTasks: 7,
      }),
    ]);
    manager.rows = [fakeRow()];
    await signedIn(backend, '/settings/calendars/manage');

    expect(
      await screen.findByText('Home: Sync paused: would delete 38 events', {}, slow),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Review' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sync paused' });
    expect(within(dialog).getByText('38')).toBeInTheDocument();
    expect(within(dialog).getByText('7')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Allow once' }));

    await waitFor(() => expect(backend.calendars.calls).toContain('allow link-home'));
    expect(await screen.findByText('Allowed once. Home syncs now.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/would delete 38 events/)).toBeNull());
  });

  it('says what the last run did, and undoes the newest action', async () => {
    const { backend, manager } = backendWith();
    manager.rows = [fakeRow()];
    const at = new Date(Date.now() - 2 * 60_000).toISOString();
    manager.entries = [
      {
        id: 'h2',
        batchId: 'b2',
        linkId: 'link-home',
        calendar: 'Home',
        kind: 'run',
        action: 'run',
        summary: { eventsCreated: 3, eventsDeleted: 1, eventsUpdated: 2 },
        canUndo: false,
        at,
      },
      {
        id: 'h1',
        batchId: 'b1',
        linkId: 'link-home',
        calendar: 'Home',
        kind: 'action',
        action: 'delete',
        summary: { changed: 4, titles: ['A', 'B', 'C', 'D', 'E'] },
        canUndo: true,
        at,
      },
    ];
    manager.undoAnswer = { batchId: 'u1', undone: 3, notUndone: 1 };
    await signedIn(backend, '/settings/calendars/manage');

    expect(
      await screen.findByText(/^Last run .*: 3 created, 2 changed, 1 deleted$/, {}, slow),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'History' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sync history' });
    expect(await within(dialog).findByText('Deleted · Home')).toBeInTheDocument();
    expect(within(dialog).getByText('A, B, C, and 2 more')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    // Until the dialog has gone, the line behind it is hidden and "Undo" finds the dialog's own
    // button, which can unmount before the click lands (CI, !624 and !625).
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), slow);

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(
      await screen.findByText('Undone: 3 items put back. 1 changed since, so it stays.', {}, slow),
    ).toBeInTheDocument();
    expect(backend.calendars.calls).toContain('undo b1');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull(), slow);
  });

  it('filters by state, keeps the filter in the address, and asks the server for it', async () => {
    const { backend, manager } = backendWith();
    manager.rows = [
      fakeRow(),
      fakeRow({
        id: 'row-task-2',
        taskId: 'T2',
        title: 'Retry me',
        state: 'attention',
        reason: 'refused',
      }),
    ];
    await signedIn(backend, '/settings/calendars/manage');

    await userEvent.click(
      await screen.findByRole('button', { name: 'All states: All states' }, slow),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Needs attention · 1' }));

    await waitFor(() => expect(manager.reads.at(-1)).toEqual({ state: 'attention' }));
    expect(await screen.findByRole('table', { name: 'Synced tasks · 1' })).toBeInTheDocument();
    expect(screen.getByText('Retry me')).toBeInTheDocument();
    expect(screen.queryByText('Quarterly report')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('pauses and syncs one calendar from the header only when the filter picks it', async () => {
    const { backend, manager } = backendWith([
      fakeLink({ mode: 'sync' }),
      fakeLink({ id: 'link-work', name: 'Work', mode: 'sync' }),
    ]);
    manager.rows = [fakeRow()];
    await signedIn(backend, '/settings/calendars/manage');
    await screen.findByText('2 calendars in use', {}, slow);
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Calendar: All calendars' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Home' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(backend.calendars.calls).toContain('pause link-home'));
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
  });

  it("opens a calendar's manager and pauses it from its row in Settings", async () => {
    const { backend, manager } = backendWith([fakeLink({ mode: 'sync' })]);
    manager.rows = [fakeRow()];
    await signedIn(backend, '/settings/calendars');

    await userEvent.click(await screen.findByRole('button', { name: /^Home: / }, slow));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Pause sync' }));
    await waitFor(() => expect(backend.calendars.calls).toContain('pause link-home'));
    expect(await screen.findByText('Sync paused')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^Home: / }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Manage synced tasks' }));
    expect(await screen.findByRole('heading', { name: 'Calendar sync' }, slow)).toBeInTheDocument();
    await waitFor(() => expect(manager.reads.at(-1)).toEqual({ link: 'link-home' }));
  });

  it('links the sync menu to the manager, and says when a calendar needs attention', async () => {
    const { backend } = backendWith([
      fakeLink({
        mode: 'sync',
        pausedAt: new Date().toISOString(),
        pauseReason: 'delete_guard',
        guardEvents: 25,
      }),
    ]);
    await signedIn(backend, '/today');
    await userEvent.click(await screen.findByRole('button', { name: /^Sync:/ }, slow));
    const item = await screen.findByRole('menuitem', { name: /Calendar sync/ });
    expect(await within(item).findByText('Calendar sync needs attention')).toBeInTheDocument();
    await userEvent.click(item);
    expect(await screen.findByRole('heading', { name: 'Calendar sync' }, slow)).toBeInTheDocument();
  });

  it('drops a Show more page that comes after the rows were read again, so no row shows twice', async () => {
    const { backend, manager } = backendWith();
    manager.rows = [
      fakeRow({ id: 'r1', taskId: 'T1', title: 'Pay rent' }),
      fakeRow({ id: 'r2', taskId: 'T2', title: 'Send invoices' }),
      fakeRow({ id: 'r3', taskId: 'T3', title: 'Book flights' }),
    ];
    manager.pageSize = 2;
    let release!: () => void;
    manager.nextPageWait = new Promise((done) => (release = done));
    await signedIn(backend, '/settings/calendars/manage');

    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }, slow));
    // While the next page is on its way, an action reads the rows again from the start.
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Pay rent' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Leave out/ }));
    await waitFor(() => expect(backend.calendars.calls).toContain('act r1 leave_out'));
    await waitFor(() => expect(manager.reads.length).toBeGreaterThanOrEqual(3));
    release();

    await waitFor(() => expect(screen.getByRole('button', { name: 'Show more' })).toBeEnabled());
    expect(screen.getAllByText('Pay rent')).toHaveLength(1);
    expect(screen.getAllByText('Send invoices')).toHaveLength(1);
    expect(screen.queryByText('Book flights')).toBeNull();
  });

  describe('on a phone', () => {
    beforeEach(() => mockViewport('phone'));

    it("opens a row's actions in a sheet, and the other filters from the header", async () => {
      const { backend, manager } = backendWith();
      manager.rows = [fakeRow({ title: 'Team offsite', state: 'attention', reason: 'refused' })];
      await signedIn(backend, '/settings/calendars/manage');

      await userEvent.click(await screen.findByRole('button', { name: /Team offsite/ }, slow));
      const sheet = await screen.findByRole('dialog', { name: 'Team offsite' });
      expect(within(sheet).getByText('The calendar refused the change.')).toBeInTheDocument();
      await userEvent.click(within(sheet).getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(backend.calendars.calls).toContain('act row-task-1 retry'));
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'Team offsite' })).toBeNull(),
      );

      await userEvent.click(screen.getByRole('button', { name: 'Filters' }));
      const filters = await screen.findByRole('dialog', { name: 'Filters' });
      expect(within(filters).getByRole('textbox', { name: 'Search' })).toBeInTheDocument();
      expect(within(filters).getByRole('button', { name: 'Tag: Any tag' })).toBeInTheDocument();
    });
  });
});
