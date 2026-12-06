import { act, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inboxList } from '../../core/lists.ts';
import { createTask } from '../../core/tasks.ts';
import type { WorkspaceFile } from '../../core/types.ts';
import { preloadPages } from '../lazyPages.ts';
import { preloadParts } from '../lazyParts.ts';
import { AppProviders } from '../providers.tsx';
import { AppRoutes } from '../routes.tsx';
import { CenteredCard } from '../layout/CenteredCard.tsx';
import { PageLoadFailed } from '../layout/LoadBoundary.tsx';
import { testStore } from '../../test/renderApp.tsx';
import { SNAPSHOT_ID } from './startSnapshot.ts';
import { EMPTY_VIEW_WAIT_MS } from './useDropStartSnapshot.ts';

// Plan C: the last-seen screen (public/boot-snapshot.js puts it over the page) goes the moment the
// live screen is drawn: with the first rows, or a moment after an empty view.

/** The page as public/boot-snapshot.js leaves it: the copy over everything. */
function coverPage() {
  document.body.insertAdjacentHTML('beforeend', `<div id="${SNAPSHOT_ID}">Buy milk</div>`);
}

const covered = () => document.getElementById(SNAPSHOT_ID) !== null;

/**
 * The Inbox with `count` tasks, and whether the copy was still there at each commit with rows.
 * `fakeTimers`: the page's timeouts run on the test's clock from the first render (the workspace
 * itself is opened on the real one).
 */
async function openInbox(count: number, { fakeTimers = false } = {}) {
  const store = testStore();
  await store.getState().init();
  store.getState().apply((ctx, ws) => {
    let next: WorkspaceFile = ws;
    for (let n = 1; n <= count; n++) {
      next = createTask(ctx, next, { title: `Chore ${n}`, listId: inboxList(next).id }).workspace;
    }
    return next;
  });
  await Promise.all([preloadPages(), preloadParts()]);
  const coveredWithRows: boolean[] = [];
  if (fakeTimers) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  coverPage();
  render(
    <AppProviders store={store}>
      <MemoryRouter initialEntries={['/inbox']}>
        <Profiler
          id="page"
          onRender={() => {
            if (document.querySelector('[aria-label^="Open Chore "]'))
              coveredWithRows.push(covered());
          }}
        >
          <AppRoutes />
        </Profiler>
      </MemoryRouter>
    </AppProviders>,
  );
  return coveredWithRows;
}

/**
 * Waits on the real clock (setInterval, which the tests leave real) until `found`: Testing
 * Library's findBy waits on a timeout of its own, which the test's clock would hold.
 */
async function until(found: () => boolean) {
  await act(
    () =>
      new Promise<void>((resolve) => {
        const poll = setInterval(() => {
          if (!found()) return;
          clearInterval(poll);
          resolve();
        }, 10);
      }),
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the last-seen screen at a start', () => {
  // First in the file: the rows mark is left once a page, as at a real start.
  it('goes in the same commit that draws the first rows', async () => {
    const coveredWithRows = await openInbox(3);
    await screen.findAllByRole('button', { name: /^Open Chore / });

    expect(coveredWithRows[0]).toBe(false);
    expect(covered()).toBe(false);
  });

  it('stays a moment over an empty view, whose tasks may be on their way, then goes', async () => {
    // On the test's clock: a slow runner taking longer than the wait to find the view would see
    // the copy already gone.
    await openInbox(0, { fakeTimers: true });
    await until(() => document.querySelector('[data-testid="empty-mark"]') !== null);
    expect(screen.getByRole('heading', { name: /Mess Drawer|Inbox/ })).toBeInTheDocument();

    expect(covered()).toBe(true);
    act(() => vi.advanceTimersByTime(EMPTY_VIEW_WAIT_MS - 1));
    expect(covered()).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(covered()).toBe(false);
  });

  it('goes at once for a screen with no rows: a card (the join question, a crash) or a failed page', () => {
    coverPage();
    const card = render(
      <CenteredCard title="Keep these tasks?" subtitle="">
        <p />
      </CenteredCard>,
    );
    expect(covered()).toBe(false);
    card.unmount();

    coverPage();
    render(<PageLoadFailed />);
    expect(covered()).toBe(false);
  });
});
