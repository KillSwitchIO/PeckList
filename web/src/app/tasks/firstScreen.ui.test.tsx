import { act, render, screen, within } from '@testing-library/react';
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
import { testStore } from '../../test/renderApp.tsx';

// Startup (Ben, 2026-12-04): a long view comes on the page with the rows that fit on the screen,
// and the rest follow straight after, so the first rows show sooner and every row is still there
// for the keyboard, drags and find. jsdom's window is 768 px high: 20 rows of 40 px, and 5 more.
const FIRST_SCREEN = 25;

const rows = (scope: HTMLElement | Document = document) =>
  scope.querySelectorAll('[aria-label^="Open Chore "]').length;

/** `count` more tasks in the Inbox, numbered on from `from`. */
function addChores(store: ReturnType<typeof testStore>, count: number, from = 1) {
  store.getState().apply((ctx, ws) => {
    let next: WorkspaceFile = ws;
    for (let n = from; n < from + count; n++) {
      next = createTask(ctx, next, { title: `Chore ${n}`, listId: inboxList(next).id }).workspace;
    }
    return next;
  });
}

/**
 * The Inbox with `count` tasks; what the page held at the commit that put them on it. With `later`,
 * that many more arrive once the Inbox is on the page (as in the Android app, where tasks come from
 * its own storage), and what counts is the commit that put those on it.
 */
async function openInbox(count: number, later = 0) {
  const store = testStore();
  await store.getState().init();
  addChores(store, count);
  await Promise.all([preloadPages(), preloadParts()]);
  let first: { rows: number; more: boolean } | null = null;
  render(
    <AppProviders store={store}>
      <MemoryRouter initialEntries={['/inbox']}>
        <Profiler
          id="page"
          onRender={() => {
            // The first commit with the rows in it that it waits for.
            if (first === null && rows() > (later > 0 ? count : 0)) {
              first = {
                rows: rows(),
                more: screen.queryByRole('button', { name: /Show/ }) !== null,
              };
            }
          }}
        >
          <AppRoutes />
        </Profiler>
      </MemoryRouter>
    </AppProviders>,
  );
  await screen.findAllByRole('button', { name: /^Open Chore / });
  if (later > 0) act(() => addChores(store, later, count + 1));
  return () => first as { rows: number; more: boolean } | null;
}

describe('a long view at the start', () => {
  it('comes on the page with the rows that fit on the screen, and the rest straight after', async () => {
    const first = await openInbox(120);
    expect(first()).toEqual({ rows: FIRST_SCREEN, more: false });
    // Then every row, in one list.
    expect(rows()).toBe(120);
    const list = screen.getByRole('button', { name: 'Open Chore 120' }).closest('ul')!;
    expect(rows(list)).toBe(120);
  });

  it('offers "Show more" only for rows past the page, not for those still to come', async () => {
    const first = await openInbox(230);
    expect(first()?.more).toBe(false);
    // 200 rows, then the button for the other 30.
    expect(rows()).toBe(200);
    expect(screen.getByRole('button', { name: /Show 30 more/ })).toBeInTheDocument();
  });

  it('also when its tasks arrive after the view is on the page', async () => {
    const first = await openInbox(3, 120);
    expect(first()).toEqual({ rows: FIRST_SCREEN, more: false });
    expect(rows()).toBe(123);
  });

  it('draws a short view whole at once', async () => {
    const first = await openInbox(12);
    expect(first()).toEqual({ rows: 12, more: false });
    expect(within(document.body).getAllByRole('button', { name: /^Open Chore / })).toHaveLength(12);
  });
});
