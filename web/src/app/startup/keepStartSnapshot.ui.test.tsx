import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localTimeZone, todayIn } from '../../core/dates.ts';
import { inboxList } from '../../core/lists.ts';
import { createTask, setTaskStatus } from '../../core/tasks.ts';
import { preloadPages } from '../lazyPages.ts';
import { preloadParts } from '../lazyParts.ts';
import { AppProviders } from '../providers.tsx';
import { AppRoutes } from '../routes.tsx';
import { testStore } from '../../test/renderApp.tsx';
import { createAjvValidator } from '../../adapters/ajv-validator.ts';
import { createMemoryStorage } from '../../adapters/memory-storage.ts';
import { createUlidGenerator } from '../../adapters/ulid-ids.ts';
import { FakeBackend } from '../../test/fakeTransport.ts';
import { createWorkspaceStore } from '../store/workspaceStore.ts';
import { createSyncEngine } from '../sync/syncEngine.ts';
import { clearStartSnapshot, keptSnapshot, SNAPSHOT_STORAGE } from './startSnapshot.ts';
import { RESAVE_AFTER_MS } from './useKeepStartSnapshot.ts';

// Plan C: the copy kept for the next start must match the tasks as they are (QA, 0.18.0-rc.2: a
// task completed, then the app left while scrolled down or from another view, showed open at the
// next start for a moment, then went and the rows moved up).

/** The page leaves the screen (the phone's app switcher, another tab): the copy is kept then. */
function hide() {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
}

function scrollTo(y: number) {
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
}

/** The copy's row for `title`, and whether its check box is ticked (null: no such row). */
function rowInCopy(title: string): { ticked: boolean } | null {
  const kept = keptSnapshot();
  if (!kept) return null;
  const page = document.createElement('template');
  page.innerHTML = kept.html;
  const row = Array.from(page.content.querySelectorAll('li')).find((each) =>
    each.textContent?.includes(title),
  );
  if (!row) return null;
  // The row's check is its first button, with a tick drawn in it once done.
  return { ticked: row.querySelector('button')?.querySelector('svg') != null };
}

/** Today with "Buy milk" on it, drawn into #root as a start draws it, its copy kept. */
async function todayWithMilk() {
  const store = testStore();
  await store.getState().init();
  let id = '';
  store.getState().apply((ctx, ws) => {
    const made = createTask(ctx, ws, {
      title: 'Buy milk',
      listId: inboxList(ws).id,
      schedule: {
        start: todayIn(localTimeZone(), Date.now()),
        end: null,
        allDay: true,
        timeZone: localTimeZone(),
      },
    });
    id = made.task.id;
    return made.workspace;
  });
  await Promise.all([preloadPages(), preloadParts()]);
  const root = document.body.appendChild(document.createElement('div'));
  root.id = 'root';
  render(
    <AppProviders store={store}>
      <MemoryRouter initialEntries={['/today']}>
        <AppRoutes />
      </MemoryRouter>
    </AppProviders>,
    { container: root },
  );
  await screen.findByRole('button', { name: /Buy milk/ });
  hide();
  expect(rowInCopy('Buy milk')).toEqual({ ticked: false });
  const complete = () =>
    act(() => store.getState().apply((ctx, ws) => setTaskStatus(ctx, ws, id, 'done')));
  return { complete };
}

beforeEach(() => {
  localStorage.clear();
  scrollTo(0);
});

afterEach(() => {
  vi.useRealTimers();
  scrollTo(0);
  document.getElementById('root')?.remove();
});

describe('the copy kept for the next start', () => {
  it('is not kept from before a change the page could not copy (left scrolled down)', async () => {
    const { complete } = await todayWithMilk();
    scrollTo(400);
    complete();
    hide();

    // No copy rather than one that shows the completed task open.
    expect(localStorage.getItem(SNAPSHOT_STORAGE)).toBeNull();
  });

  it('is kept again once the page shows the change', async () => {
    const { complete } = await todayWithMilk();
    // The change and the moment after it on the test's clock, with nothing awaited in between: a
    // slow runner can neither stretch the moment nor run the start's own keep (SETTLED_AFTER_MS)
    // inside it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    complete();
    act(() => vi.advanceTimersByTime(RESAVE_AFTER_MS - 1));
    expect(keptSnapshot()).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    // Left a moment later from another view: the copy was kept while Today showed the change.
    scrollTo(400);
    hide();

    const row = rowInCopy('Buy milk');
    expect(row === null || row.ticked).toBe(true);
    expect(keptSnapshot()).not.toBeNull();
  });
});

describe('a first visit', () => {
  it("keeps a copy once the account's own rows are drawn (QA, 0.18.0-rc.2: only the second did)", async () => {
    const backend = new FakeBackend();
    backend.addAccount('sam', 'a long enough password');
    const transport = backend.device();
    transport.session = 'sam';
    // As the browser's store is made: adopting the account forgets anything kept (Security N2).
    const store = createWorkspaceStore({
      storage: createMemoryStorage(),
      validator: createAjvValidator(),
      ids: createUlidGenerator(),
      node: 'test',
      forgetShown: clearStartSnapshot,
    });
    const sync = createSyncEngine({
      transport,
      workspace: store,
      storage: createMemoryStorage(),
      debounceMs: 60_000,
      intervalMs: 600_000,
    });
    await Promise.all([preloadPages(), preloadParts()]);
    const root = document.body.appendChild(document.createElement('div'));
    root.id = 'root';
    render(
      <AppProviders store={store} sync={sync}>
        <MemoryRouter initialEntries={['/today']}>
          <AppRoutes />
        </MemoryRouter>
      </AppProviders>,
      { container: root },
    );
    await waitFor(() => expect(sync.getState().phase).toBe('ready'));
    act(() =>
      store.getState().apply(
        (ctx, ws) =>
          createTask(ctx, ws, {
            title: 'Buy milk',
            listId: inboxList(ws).id,
            schedule: {
              start: todayIn(localTimeZone(), Date.now()),
              end: null,
              allDay: true,
              timeZone: localTimeZone(),
            },
          }).workspace,
      ),
    );
    await screen.findByRole('button', { name: /Buy milk/ });
    hide();

    expect(rowInCopy('Buy milk')).toEqual({ ticked: false });
    expect(keptSnapshot()?.owner).toBe(sync.getState().account!.id);
  });
});
