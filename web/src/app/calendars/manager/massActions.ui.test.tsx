import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '../../../adapters/memory-storage.ts';
import type { CalendarLinkInfo } from '../../../ports/calendars.ts';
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
  links: CalendarLinkInfo[] = [
    fakeLink({ mode: 'sync', tagId: 'tag-home', syncedAt: new Date().toISOString() }),
  ],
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

const threeTasks = () => [
  fakeRow({ id: 'row-1', taskId: 'T1', title: 'Pay rent' }),
  fakeRow({ id: 'row-2', taskId: 'T2', title: 'Send invoices' }),
  fakeRow({ id: 'row-3', taskId: 'T3', title: 'Book flights' }),
];

describe('Calendar Sync Manager mass actions (PL-134, part 2b)', () => {
  it('leaves out two chosen rows after the preview, then undoes it from the snackbar', async () => {
    const { backend, manager } = backendWith();
    manager.rows = threeTasks();
    await signedIn(backend, '/settings/calendars/manage');

    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select Pay rent' }, slow));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Send invoices' }));
    const bar = screen.getByRole('toolbar', { name: 'Actions for the selected rows' });
    expect(within(bar).getByText('2 selected')).toBeInTheDocument();

    await userEvent.click(within(bar).getByRole('button', { name: 'Leave out' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('2 tasks change')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Leave out' }));

    await waitFor(() =>
      expect(backend.calendars.calls).toContain('mass leave_out row-1,row-2 expect:0'),
    );
    expect(await screen.findByText('Done: 2 changed.')).toBeInTheDocument();
    // The selection is gone with the action.
    expect(screen.queryByRole('toolbar', { name: 'Actions for the selected rows' })).toBeNull();

    // The snackbar's Undo (the history line has its own for the same batch).
    const snackbar = screen
      .getAllByRole('alert')
      .find((each) => each.textContent?.includes('Done: 2 changed.'));
    await userEvent.click(within(snackbar!).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(backend.calendars.calls).toContain('undo mass-1'));
  });

  it('picks every row of the filter, and shows the new numbers when deletes grew since the preview', async () => {
    const { backend, manager } = backendWith();
    manager.rows = threeTasks();
    manager.pageSize = 1;
    manager.previewDeletes = 2;
    manager.changedDeletes = 4;
    await signedIn(backend, '/settings/calendars/manage');

    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select Pay rent' }, slow));
    await userEvent.click(screen.getByRole('button', { name: 'Select all 3 for this filter' }));
    const bar = screen.getByRole('toolbar', { name: 'Actions for the selected rows' });
    expect(within(bar).getByText('All 3 matching rows selected')).toBeInTheDocument();

    await userEvent.click(within(bar).getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      await within(dialog).findByText('2 events will be deleted from Home'),
    ).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    // Refused: the run would now delete more. The new count is shown before anything is done.
    expect(
      await within(dialog).findByText('The numbers changed since. Check them and confirm again.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('4 events will be deleted from Home')).toBeInTheDocument();
    expect(backend.calendars.calls).toContain('mass delete all expect:2');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(backend.calendars.calls).toContain('mass delete all expect:4'));
    expect(await screen.findByText('Done: 3 changed.')).toBeInTheDocument();
  });

  it('offers only what applies to the chosen rows', async () => {
    const { backend, manager } = backendWith();
    manager.rows = [
      fakeRow({
        id: 'row-ev',
        section: 'calendar',
        taskId: null,
        eventId: 'ev-1',
        title: 'Board meeting',
        state: 'shown',
      }),
    ];
    await signedIn(backend, '/settings/calendars/manage');

    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'Select Board meeting' }, slow),
    );
    const bar = screen.getByRole('toolbar', { name: 'Actions for the selected rows' });
    expect(within(bar).getByRole('button', { name: 'Leave out' })).toBeDisabled();
    expect(within(bar).getByRole('button', { name: 'Delete' })).toBeDisabled();
    await userEvent.click(within(bar).getByRole('button', { name: 'More' }));
    expect(await screen.findByRole('menuitem', { name: 'Hide' })).not.toHaveAttribute(
      'aria-disabled',
    );
    expect(screen.getByRole('menuitem', { name: 'Complete' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('reviews the filtered calendar from More: an unticked task is left out, an unticked event skipped', async () => {
    const { backend, manager } = backendWith();
    manager.rows = threeTasks();
    manager.reviewAnswer = {
      create: [{ taskId: 'T1', title: 'Pay rent', date: '2026-12-08' }],
      createCount: 1,
      import: [
        { eventId: 'ev-1', title: 'Dentist', date: '2026-12-10', reason: null },
        { eventId: 'ev-2', title: 'Recital', date: '2026-12-12', reason: null },
      ],
      importCount: 2,
      skip: [{ eventId: 'ev-3', title: 'Board meeting', date: null, reason: 'not_organizer' }],
      skipCount: 1,
      pairs: 0,
      past: 0,
    };
    await signedIn(backend, '/settings/calendars/manage?link=link-home');

    await userEvent.click(await screen.findByRole('button', { name: 'More actions' }, slow));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Review' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review before syncing' });
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: /Pay rent/ }));
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Recital/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Show skipped and why' }));
    expect(within(dialog).getByText('Board meeting')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(backend.calendars.calls).toContain(
        'mode link-home sync tag:tag-home leaveOut:T1 skip:ev-2',
      ),
    );
    expect(backend.calendars.calls).toContain('review link-home tag:tag-home');
    expect(await screen.findByText('Saved. Home syncs now.')).toBeInTheDocument();
  });

  it('cleans up the filtered calendar from More after saying what it removes and keeps', async () => {
    const { backend, manager } = backendWith();
    manager.rows = threeTasks();
    manager.cleanupAnswer = {
      events: 3,
      deleted: 0,
      failed: 0,
      keptFromCalendar: 1,
      keptMissing: 0,
      keptOthers: 0,
    };
    await signedIn(backend, '/settings/calendars/manage?link=link-home');

    await userEvent.click(await screen.findByRole('button', { name: 'More actions' }, slow));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Clean up' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      await within(dialog).findByText('1 kept: its task came from the calendar'),
    ).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove 3 events' }));

    await waitFor(() => expect(backend.calendars.calls).toContain('cleanup link-home'));
    expect(
      await screen.findByText('Cleaning up Home. Its events are removed in the background.'),
    ).toBeInTheDocument();
  });

  it('adds tasks to a calendar from More', async () => {
    const { backend, manager } = backendWith();
    manager.rows = threeTasks();
    await signedIn(backend, '/settings/calendars/manage?link=link-home');

    await userEvent.click(await screen.findByRole('button', { name: 'More actions' }, slow));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Add tasks to a calendar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add tasks to a calendar' });
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'List' }));
    const options = await screen.findAllByRole('option');
    await userEvent.click(options[0]!);
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(
        backend.calendars.calls.some((call) => /^mass add list:\S+ link:link-home/.test(call)),
      ).toBe(true),
    );
  });

  it('reviews before syncing a calendar with a tag from Settings, and Start syncing sends the choices', async () => {
    const { backend, manager } = backendWith([fakeLink({ mode: 'off' })]);
    manager.reviewAnswer = {
      create: [],
      createCount: 0,
      import: [{ eventId: 'ev-1', title: 'Dentist', date: '2026-12-10', reason: null }],
      importCount: 1,
      skip: [],
      skipCount: 0,
      pairs: 0,
      past: 0,
    };
    await signedIn(backend, '/settings/calendars');

    await userEvent.click(await screen.findByRole('button', { name: 'Home: Off' }, slow));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Sync with a tag/ }));
    const tagDialog = await screen.findByRole('dialog', { name: 'Sync Home with a tag' });
    await userEvent.type(within(tagDialog).getByLabelText('New tag name'), 'Family');
    await userEvent.click(within(tagDialog).getByRole('button', { name: 'Review' }));

    const review = await screen.findByRole('dialog', { name: 'Review before syncing' }, slow);
    await userEvent.click(await within(review).findByRole('checkbox', { name: /Dentist/ }));
    await userEvent.click(within(review).getByRole('button', { name: 'Start syncing' }));

    await waitFor(() =>
      expect(
        backend.calendars.calls.some((call) =>
          /^mode link-home sync tag:\S+ skip:ev-1$/.test(call),
        ),
      ).toBe(true),
    );
    expect(backend.calendars.calls.some((call) => call.startsWith('review link-home tag:'))).toBe(
      true,
    );
    // Nothing was synced before the review was saved.
    expect(backend.calendars.calls.filter((call) => call.startsWith('mode '))).toHaveLength(1);
    expect(await screen.findByRole('button', { name: /^Home: Sync: family/ })).toBeInTheDocument();
  });

  describe('deleting a calendar PeckList made', () => {
    it('deletes it from its row in Settings after naming it and its events, and the row goes', async () => {
      const { backend, manager } = backendWith([
        fakeLink({
          id: 'link-made',
          name: 'PeckList',
          mode: 'sync',
          tagId: 'tag-home',
          madeByPeckList: true,
        }),
        fakeLink({ id: 'link-home', name: 'Home', mode: 'show' }),
      ]);
      manager.deleteAnswer = { events: 42 };
      await signedIn(backend, '/settings/calendars');

      // Only a calendar PeckList made can be deleted.
      await userEvent.click(await screen.findByRole('button', { name: /^Home: / }, slow));
      expect(
        await screen.findByRole('menuitem', { name: /Manage synced tasks/ }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Delete this calendar' })).toBeNull();
      await userEvent.keyboard('{Escape}');

      await userEvent.click(screen.getByRole('button', { name: /^PeckList: / }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete this calendar' }));
      const dialog = await screen.findByRole('dialog', { name: 'Delete PeckList?' });
      expect(
        await within(dialog).findByText(
          'Delete “PeckList” and its 42 events from caldav.example.com? Your tasks stay in PeckList.',
        ),
      ).toBeInTheDocument();
      expect(
        within(dialog).getByText(
          "This can't be undone, and the calendar goes for everyone it's shared with.",
        ),
      ).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Delete calendar' }));

      await waitFor(() => expect(backend.calendars.calls).toContain('deleteCalendar link-made'));
      expect(await screen.findByText('Deleted PeckList.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^PeckList: / })).toBeNull();
      expect(backend.calendars.calls).toContain('deleteCount link-made');
    });

    it('says Google Calendar for a Google calendar, and still offers the delete when its events cannot be counted', async () => {
      const { backend, manager } = backendWith([
        fakeLink({
          id: 'link-made',
          name: 'PeckList',
          mode: 'sync',
          tagId: 'tag-home',
          madeByPeckList: true,
        }),
      ]);
      backend.calendars.accounts = backend.calendars.accounts.map((account) => ({
        ...account,
        provider: 'google',
      }));
      manager.deleteAnswer = 'calendar_timed_out';
      await signedIn(backend, '/settings/calendars/manage?link=link-made');

      await userEvent.click(await screen.findByRole('button', { name: 'More actions' }, slow));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete this calendar' }));
      const dialog = await screen.findByRole('dialog', { name: 'Delete PeckList?' });
      expect(
        await within(dialog).findByText(
          /^Delete “PeckList” and every event on it from Google Calendar\?/,
        ),
      ).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Delete calendar' }));
      await waitFor(() => expect(backend.calendars.calls).toContain('deleteCalendar link-made'));
      expect(await screen.findByText('Deleted PeckList.')).toBeInTheDocument();
    });
  });

  describe('a calendar deleted outside PeckList', () => {
    const gone = () =>
      fakeLink({
        mode: 'sync',
        tagId: 'tag-home',
        pausedAt: new Date().toISOString(),
        pauseReason: 'calendar_gone',
      });

    it('says so on its row in Settings, and Remove forgets it', async () => {
      const { backend } = backendWith([gone()]);
      await signedIn(backend, '/settings/calendars');

      expect(
        await screen.findByText(/^This calendar no longer exists/, {}, slow),
      ).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
      const dialog = await screen.findByRole('dialog', { name: 'Delete Home?' });
      expect(
        within(dialog).getByText(
          'This calendar no longer exists. Remove it from PeckList? Your tasks stay.',
        ),
      ).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

      await waitFor(() => expect(backend.calendars.calls).toContain('remove link-home'));
      expect(await screen.findByText('Removed Home.')).toBeInTheDocument();
      expect(backend.calendars.calls).not.toContain('deleteCount link-home');
    });

    it('says so in the manager, with Remove instead of Resume', async () => {
      const { backend, manager } = backendWith([gone()]);
      manager.rows = threeTasks();
      await signedIn(backend, '/settings/calendars/manage');

      const banner = await screen.findByText('Home: This calendar no longer exists', {}, slow);
      const alert = banner.closest('[role="alert"]') as HTMLElement;
      expect(within(alert).queryByRole('button', { name: 'Resume' })).toBeNull();
      await userEvent.click(within(alert).getByRole('button', { name: 'Remove' }));
      await userEvent.click(
        within(await screen.findByRole('dialog', { name: 'Delete Home?' })).getByRole('button', {
          name: 'Remove',
        }),
      );
      await waitFor(() => expect(backend.calendars.calls).toContain('remove link-home'));
      expect(await screen.findByText('Removed Home.')).toBeInTheDocument();
    });
  });

  describe('on a phone', () => {
    beforeEach(() => mockViewport('phone'));

    it('chooses rows from a row sheet, then acts on them from the bar at the foot', async () => {
      const { backend, manager } = backendWith();
      manager.rows = threeTasks();
      await signedIn(backend, '/settings/calendars/manage');

      await userEvent.click(await screen.findByRole('button', { name: /Pay rent/ }, slow));
      const sheet = await screen.findByRole('dialog', { name: 'Pay rent' });
      await userEvent.click(within(sheet).getByRole('button', { name: 'Select' }));
      expect(await screen.findByRole('heading', { name: '1 selected' })).toBeInTheDocument();

      // While choosing, a tap chooses.
      await userEvent.click(screen.getByRole('checkbox', { name: 'Send invoices' }));
      expect(await screen.findByRole('heading', { name: '2 selected' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Pay rent' })).toBeChecked();

      const bar = screen.getByRole('toolbar', { name: 'Actions for the selected rows' });
      await userEvent.click(within(bar).getByRole('button', { name: 'Leave out' }));
      const confirm = await screen.findByRole('dialog', { name: 'Leave out 2 tasks' });
      await userEvent.click(await within(confirm).findByRole('button', { name: 'Leave out' }));
      await waitFor(() =>
        expect(backend.calendars.calls).toContain('mass leave_out row-1,row-2 expect:0'),
      );
      expect(await screen.findByRole('heading', { name: 'Calendar sync' })).toBeInTheDocument();
    });

    it('closes choosing from the header', async () => {
      const { backend, manager } = backendWith();
      manager.rows = threeTasks();
      await signedIn(backend, '/settings/calendars/manage');

      await userEvent.click(await screen.findByRole('button', { name: /Pay rent/ }, slow));
      await userEvent.click(
        within(await screen.findByRole('dialog', { name: 'Pay rent' })).getByRole('button', {
          name: 'Select',
        }),
      );
      await userEvent.click(await screen.findByRole('button', { name: 'Select all' }));
      expect(await screen.findByRole('heading', { name: '3 selected' })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
      expect(await screen.findByRole('heading', { name: 'Calendar sync' })).toBeInTheDocument();
      expect(screen.queryByRole('toolbar', { name: 'Actions for the selected rows' })).toBeNull();
    });
  });
});
