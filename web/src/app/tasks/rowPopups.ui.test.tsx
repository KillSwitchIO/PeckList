import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { createElement, useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inboxList } from '../../core/lists.ts';
import { createTask } from '../../core/tasks.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';

// PL-149 round 2: each row mounted its closed task menu and date sheets, which made a long Today
// slow to open. A row mounts them from their first open (useOpenedOnce). The e2e first-paint spec
// counts the other per-row cost, the time zone, in a real browser.

const mounted = vi.hoisted(() => ({ menus: 0, sheets: 0 }));

vi.mock('./TaskMenu.tsx', async (importOriginal) => {
  const real = await importOriginal<typeof import('./TaskMenu.tsx')>();
  return {
    ...real,
    TaskMenu: (props: Parameters<typeof real.TaskMenu>[0]) => {
      useEffect(() => {
        mounted.menus += 1;
      }, []);
      return createElement(real.TaskMenu, props);
    },
  };
});

// Both of a row's date sheets (the date's and the swipe's) are a PropertySheet.
vi.mock('./PropertyRow.tsx', async (importOriginal) => {
  const real = await importOriginal<typeof import('./PropertyRow.tsx')>();
  return {
    ...real,
    PropertySheet: (props: Parameters<typeof real.PropertySheet>[0]) => {
      useEffect(() => {
        mounted.sheets += 1;
      }, []);
      return createElement(real.PropertySheet, props);
    },
  };
});

beforeEach(() => {
  localStorage.clear();
  mockViewport('phone');
  mounted.menus = 0;
  mounted.sheets = 0;
});

async function inbox(...titles: string[]) {
  const store = testStore();
  await store.getState().init();
  store.getState().apply((ctx, ws) => {
    let next = ws;
    for (const title of titles)
      next = createTask(ctx, next, { title, listId: inboxList(ws).id }).workspace;
    return next;
  });
  await store.getState().flush();
  await renderApp('/inbox', store);
}

/** A finger from x0 to x1 across a row, then off. */
function swipe(row: Element, x0: number, x1: number) {
  fireEvent.pointerDown(row, {
    clientX: x0,
    clientY: 20,
    button: 0,
    pointerType: 'touch',
    pointerId: 1,
  });
  for (let i = 1; i <= 6; i += 1) {
    fireEvent.pointerMove(window, {
      clientX: x0 + ((x1 - x0) * i) / 6,
      clientY: 20,
      pointerType: 'touch',
      pointerId: 1,
    });
  }
  fireEvent.pointerUp(window, { clientX: x1, clientY: 20, pointerType: 'touch', pointerId: 1 });
}

describe("a list's rows on a phone", () => {
  it('mount no closed menu or date sheet, only the one opened', async () => {
    // The page's own popups (quick add's and the bulk bar's date) are there with any number of rows.
    await inbox('Water plants');
    await screen.findByRole('button', { name: 'Open Water plants' });
    const page = { ...mounted };
    cleanup();
    mounted.menus = 0;
    mounted.sheets = 0;

    await inbox('Water plants', 'Call the vet', 'Buy stamps', 'Fix the gate');
    const row = await screen.findByRole('button', { name: 'Open Water plants' });
    expect(screen.getByRole('button', { name: 'Open Fix the gate' })).toBeInTheDocument();
    expect(mounted).toEqual(page);

    // The counts can see a row's popup: opening one mounts it.
    fireEvent.contextMenu(row, { clientX: 20, clientY: 20 });
    expect(await screen.findByRole('slider', { name: 'Progress' })).toBeInTheDocument();
    expect(mounted.menus).toBeGreaterThan(page.menus);
    expect(mounted.sheets).toBe(page.sheets);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    swipe(screen.getByRole('button', { name: 'Open Call the vet' }), 340, 60);
    expect(await screen.findByRole('button', { name: 'Today' })).toBeInTheDocument();
    expect(mounted.sheets).toBeGreaterThan(page.sheets);
  });
});
