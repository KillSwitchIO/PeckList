// The calendar Sync Manager at a phone's width, with real layout (PL-134 part 2a): long titles,
// a paused calendar's banner, the history line and the row sheet stay on the screen; so do the
// choosing header, the bar of mass actions at the foot and a mass action's sheet (part 2b).
import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { createMemoryStorage } from '../../../adapters/memory-storage.ts';
import { FakeCalendarManager, fakeLink, fakeRow } from '../../../test/fakeCalendars.ts';
import { FakeBackend } from '../../../test/fakeTransport.ts';
import { renderApp, testStore } from '../../../test/renderApp.tsx';
import { createSyncEngine } from '../../sync/syncEngine.ts';

beforeEach(() => {
  localStorage.clear();
});

async function manager() {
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
      calendars: [
        fakeLink({
          name: 'A calendar with a rather long name for a phone',
          mode: 'sync',
          pausedAt: new Date().toISOString(),
          pauseReason: 'delete_guard',
          guardEvents: 38,
        }),
      ],
    },
  ];
  const fake = new FakeCalendarManager(backend.calendars);
  fake.rows = [
    fakeRow({ title: 'Quarterly report review with the whole finance team and the auditors' }),
    fakeRow({
      id: 'r2',
      taskId: 'T2',
      title: 'Team offsite planning',
      state: 'attention',
      reason: 'ambiguous_series',
      candidates: ['e1'],
    }),
    fakeRow({
      id: 'r3',
      section: 'calendar',
      taskId: null,
      title: 'Out of office',
      state: 'skipped',
      reason: 'out_of_office',
    }),
  ];
  fake.entries = [
    {
      id: 'h1',
      batchId: 'b1',
      linkId: 'link-home',
      calendar: 'Home',
      kind: 'run',
      action: 'run',
      summary: { eventsCreated: 3, eventsDeleted: 1, eventsUpdated: 2, tasksCreated: 4 },
      canUndo: false,
      at: new Date().toISOString(),
    },
    {
      id: 'h2',
      batchId: 'b2',
      linkId: 'link-home',
      calendar: 'Home',
      kind: 'action',
      action: 'delete',
      summary: { changed: 2 },
      canUndo: true,
      at: new Date().toISOString(),
    },
  ];
  backend.calendars.manager = fake;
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
  await renderApp('/settings/calendars/manage', store, sync);
}

const fits = () => {
  const { scrollWidth, clientWidth } = document.documentElement;
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  const over = [...document.querySelectorAll('body *')].filter((element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.right > window.innerWidth + 0.5;
  });
  expect(over.map((element) => element.outerHTML.slice(0, 120))).toEqual([]);
};

describe('the Sync Manager at a phone’s width', () => {
  it('fits the screen, rows, banner and history line', async () => {
    await manager();
    await screen.findByText(/Quarterly report review/, {}, { timeout: 10_000 });
    await screen.findByText(/would delete 38 events/);
    fits();
  });

  it("fits with a row's sheet open", async () => {
    await manager();
    fireEvent.click(
      await screen.findByRole('button', { name: /Team offsite planning/ }, { timeout: 10_000 }),
    );
    await screen.findByRole('dialog', { name: 'Team offsite planning' });
    fits();
  });

  it('fits while choosing rows, with the bar of actions and a mass action open', async () => {
    await manager();
    fireEvent.click(
      await screen.findByRole('button', { name: /Quarterly report review/ }, { timeout: 10_000 }),
    );
    const sheet = await screen.findByRole('dialog', { name: /Quarterly report review/ });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Select' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Team offsite planning' }));
    await screen.findByRole('heading', { name: '2 selected' });
    const bar = screen.getByRole('toolbar', { name: 'Actions for the selected rows' });
    // The bar sits at the foot of the screen.
    expect(bar.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight + 0.5);
    fits();

    fireEvent.click(within(bar).getByRole('button', { name: 'Delete' }));
    await screen.findByRole('dialog', { name: 'Delete 2 tasks' });
    await screen.findByText('2 tasks change');
    fits();
  });
});
