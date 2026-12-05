import { act, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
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

/** The Inbox with `count` tasks, and whether the copy was still there at each commit with rows. */
async function openInbox(count: number) {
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

describe('the last-seen screen at a start', () => {
  // First in the file: the rows mark is left once a page, as at a real start.
  it('goes in the same commit that draws the first rows', async () => {
    const coveredWithRows = await openInbox(3);
    await screen.findAllByRole('button', { name: /^Open Chore / });

    expect(coveredWithRows[0]).toBe(false);
    expect(covered()).toBe(false);
  });

  it('stays a moment over an empty view, whose tasks may be on their way, then goes', async () => {
    await openInbox(0);
    await screen.findByRole('heading', { name: /Mess Drawer|Inbox/ });

    expect(covered()).toBe(true);
    await act(() => new Promise((resolve) => setTimeout(resolve, EMPTY_VIEW_WAIT_MS + 50)));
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
