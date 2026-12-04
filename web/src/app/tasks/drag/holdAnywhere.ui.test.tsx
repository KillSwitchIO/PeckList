import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, localTimeZone, todayIn } from '../../../core/dates.ts';
import { createList, inboxList } from '../../../core/lists.ts';
import { createTag } from '../../../core/tags.ts';
import { createTask } from '../../../core/tasks.ts';
import type { WorkspaceFile } from '../../../core/types.ts';
import { mockViewport, renderApp, testStore } from '../../../test/renderApp.tsx';

// A finger held anywhere on a phone's task row drags it, not only on its title (Android 16,
// 0.17.0: the details line, date, tags, padding and subtask toggle did nothing). The checkbox's
// hold stays the task menu; a quick tap still opens what it did; a finger moving at once scrolls.

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  mockViewport('phone');
});
afterEach(() => vi.useRealTimers());

const zone = () => localTimeZone();

/** "Chores" in its own order: "Water plants" (tag, due tomorrow, two subtasks), then "Sweep". */
async function chores() {
  const store = testStore();
  await store.getState().init();
  let listId = '';
  store.getState().apply((ctx, ws) => {
    const made = createList(ctx, ws, { name: 'Chores', color: '#CFE3A3' });
    listId = made.list.id;
    const tagged = createTag(ctx, made.workspace, 'home');
    const tomorrow = addDays(todayIn(zone(), Date.now()), 1);
    const water = createTask(ctx, tagged.workspace, {
      title: 'Water plants',
      listId,
      tags: [tagged.tag.id],
      due: { at: tomorrow, allDay: true, timeZone: zone() },
    });
    let next: WorkspaceFile = water.workspace;
    for (const title of ['Fill can', 'Check soil']) {
      next = createTask(ctx, next, { title, listId, parentId: water.task.id }).workspace;
    }
    return createTask(ctx, next, { title: 'Sweep', listId }).workspace;
  });
  await store.getState().flush();
  localStorage.setItem('pecklist.listGrouping', JSON.stringify({ [listId]: 'none' }));
  await renderApp(`/lists/${listId}`, store);
  const title = await screen.findByRole('button', { name: 'Open Water plants' });
  const row = title.closest<HTMLElement>('[data-drag-row]')!;
  const meta = within(row).getByTestId('task-meta');
  const checkbox = within(row).getByRole('checkbox', { name: 'Complete Water plants' });
  return {
    store,
    row,
    spots: {
      'the title text': row.querySelector<HTMLElement>('[data-row-title]')!,
      'the padding around the title': title.parentElement!,
      'the details line': meta,
      'a tag': within(meta).getByText('home'),
      'the due date': within(row).getByTestId('task-date'),
      'the subtask count': within(meta).getByText('0/2'),
      'the space under the checkbox': checkbox.parentElement!,
      'the subtask toggle': within(row).getByRole('button', {
        name: 'Hide subtasks of Water plants',
      }),
    },
    checkbox,
  };
}

const at = { pointerType: 'touch', pointerId: 4, clientX: 100, clientY: 200 };

/** A finger down on `element`, held still for `ms` (fake timers on). */
function press(element: Element, ms: number) {
  fireEvent.pointerDown(element, { ...at, button: 0 });
  act(() => vi.advanceTimersByTime(ms));
}

/** The finger moving down by `by` px, as a phone sends it: a touch move and a pointer move. */
function moveFinger(by: number) {
  const point = { clientX: 100, clientY: 200 + by };
  const scrolls = fireEvent.touchMove(document, { touches: [point] });
  fireEvent.pointerMove(window, { ...at, ...point });
  return scrolls;
}

function lift(element: Element) {
  fireEvent.pointerUp(window, at);
  fireEvent.touchEnd(document, { changedTouches: [{ clientX: 100, clientY: 200 }] });
  fireEvent.pointerUp(element, at);
}

const dragging = () => screen.queryByTestId('drag-card') !== null;
const sheetOpen = () => screen.queryByRole('region', { name: 'Task details' }) !== null;

describe('holding a task row on a phone', () => {
  it.each([
    'the title text',
    'the padding around the title',
    'the details line',
    'a tag',
    'the due date',
    'the subtask count',
    'the space under the checkbox',
    'the subtask toggle',
  ] as const)('drags it when held on %s', async (spot) => {
    const { spots } = await chores();
    vi.useFakeTimers();
    press(spots[spot], 600);
    // Once the hold has armed the drag, the finger moving holds the page still.
    expect(moveFinger(40)).toBe(false);
    expect(dragging()).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    lift(spots[spot]);
    expect(dragging()).toBe(false);
  });

  it('dragged by its date, lands in its new place', async () => {
    const { store, spots } = await chores();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      // jsdom has no layout: rows 40 px apart from y = 100, the zone around them.
      const rows = [...document.querySelectorAll('[data-drag-row]')];
      const box = (top: number, height: number) =>
        ({
          top,
          bottom: top + height,
          left: 0,
          right: 400,
          height,
          width: 400,
          x: 0,
          y: top,
        }) as DOMRect;
      if (this.hasAttribute('data-drag-row')) return box(100 + rows.indexOf(this) * 40, 40);
      if (this.hasAttribute('data-drag-zone')) return box(100, rows.length * 40);
      return box(0, 0);
    });
    vi.useFakeTimers();
    const date = spots['the due date'];
    fireEvent.pointerDown(date, { ...at, button: 0, clientY: 120 });
    act(() => vi.advanceTimersByTime(600));
    // Down past the last row (Sweep, the fourth): Water plants goes last, its subtasks with it.
    fireEvent.pointerMove(window, { ...at, clientY: 140 });
    fireEvent.pointerMove(window, { ...at, clientY: 270 });
    lift(date);
    vi.useRealTimers();
    await waitFor(() => {
      const tasks = store.getState().workspace!.entities.tasks;
      const order = (title: string) => tasks.find((task) => task.title === title)!.order;
      expect(order('Water plants') > order('Sweep')).toBe(true);
    });
  });

  it('opens the task menu when held on the checkbox, and drags nothing', async () => {
    const { checkbox } = await chores();
    vi.useFakeTimers();
    press(checkbox, 600);
    moveFinger(40);
    expect(dragging()).toBe(false);
    lift(checkbox);
    vi.useRealTimers();
    expect(await screen.findByRole('menu')).toBeInTheDocument();
  });

  it("a held checkbox's menu still closes when the phone cancels the touch instead of a lift", async () => {
    const { checkbox } = await chores();
    vi.useFakeTimers();
    press(checkbox, 600);
    // Android 16 ends a held touch with a cancel (its own long press, or the finger moving on),
    // and sends no lift and no click after it.
    fireEvent.pointerCancel(window, at);
    fireEvent.pointerCancel(checkbox, at);
    vi.useRealTimers();
    const menu = await screen.findByRole('menu');
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)));
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('a held finger let go without moving opens nothing: not the task, the date or the subtasks', async () => {
    const { spots } = await chores();
    for (const spot of ['the details line', 'the due date', 'the subtask toggle'] as const) {
      vi.useFakeTimers();
      press(spots[spot], 600);
      lift(spots[spot]);
      // The click a phone may send after the lift.
      fireEvent.click(spots[spot]);
      vi.useRealTimers();
      expect(sheetOpen()).toBe(false);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByRole('button', { name: 'Open Fill can' })).toBeInTheDocument();
      await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    }
  });

  it('a long press sent to the next row (as a phone may) opens no menu there', async () => {
    await chores();
    const sweep = screen.getByRole('button', { name: 'Open Sweep' });
    const fillCan = screen.getByRole('button', { name: 'Open Fill can' });
    fireEvent.pointerDown(sweep, { ...at, button: 0 });
    // Chrome marks the long press's context menu as a finger's.
    fireEvent(
      fillCan,
      Object.assign(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }), {
        pointerType: 'touch',
      }),
    );
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.pointerUp(window, at);
  });

  it("a finger's long press opens no menu even when no row saw the finger go down", async () => {
    await chores();
    const fillCan = screen.getByRole('button', { name: 'Open Fill can' });
    // A mouse pressed a row last; then a finger went down beside the rows (a heading, a gap)
    // and the phone nudged its long press onto this row.
    fireEvent.pointerDown(fillCan, { button: 0, pointerType: 'mouse', clientX: 20, clientY: 20 });
    fireEvent.pointerUp(fillCan, { button: 0, pointerType: 'mouse', clientX: 20, clientY: 20 });
    fireEvent(
      fillCan,
      Object.assign(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }), {
        pointerType: 'touch',
      }),
    );
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a right click with a mouse still opens the menu', async () => {
    await chores();
    const sweep = screen.getByRole('button', { name: 'Open Sweep' });
    fireEvent.pointerDown(sweep, { button: 2, pointerType: 'mouse', clientX: 20, clientY: 20 });
    fireEvent.contextMenu(sweep, { clientX: 20, clientY: 20 });
    expect(await screen.findByRole('menu')).toBeInTheDocument();
  });
});

describe('tapping and scrolling a task row on a phone, as before', () => {
  it('a tap on the title or the details line opens the task', async () => {
    const { spots } = await chores();
    for (const spot of ['the title text', 'the details line'] as const) {
      fireEvent.pointerDown(spots[spot], { ...at, button: 0 });
      lift(spots[spot]);
      fireEvent.click(spots[spot]);
      expect(await screen.findByRole('region', { name: 'Task details' })).toBeInTheDocument();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await waitFor(() => expect(sheetOpen()).toBe(false));
    }
  });

  it('a tap on the date opens its picker, not the task', async () => {
    const { spots } = await chores();
    const date = spots['the due date'];
    fireEvent.pointerDown(date, { ...at, button: 0 });
    lift(date);
    fireEvent.click(date);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(sheetOpen()).toBe(false);
  });

  it('a tap on the subtask toggle hides the subtasks', async () => {
    const { spots } = await chores();
    const toggle = spots['the subtask toggle'];
    fireEvent.pointerDown(toggle, { ...at, button: 0 });
    lift(toggle);
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open Fill can' })).toBeNull());
  });

  it.each(['the details line', 'the due date', 'the title text'] as const)(
    'a finger moving at once from %s scrolls the page, and the hold never drags',
    async (spot) => {
      const { spots } = await chores();
      vi.useFakeTimers();
      press(spots[spot], 100);
      // Not held back: the page is free to scroll.
      expect(moveFinger(30)).toBe(true);
      act(() => vi.advanceTimersByTime(600));
      expect(moveFinger(80)).toBe(true);
      expect(dragging()).toBe(false);
      lift(spots[spot]);
    },
  );
});

describe('holding a row where rows are picked (Due dates)', () => {
  async function dueDates() {
    const store = testStore();
    await store.getState().init();
    store.getState().apply(
      (ctx, ws) =>
        createTask(ctx, ws, {
          title: 'Pay rent',
          listId: inboxList(ws).id,
          due: { at: addDays(todayIn(zone(), Date.now()), 2), allDay: true, timeZone: zone() },
        }).workspace,
    );
    await store.getState().flush();
    await renderApp('/due', store);
    const title = await screen.findByRole('button', { name: 'Open Pay rent' });
    return title.closest('li')!;
  }
  // Hidden too: an open menu hides the rest of the page from the accessibility tree.
  const picking = () =>
    screen.queryByRole('toolbar', { name: 'Change due dates', hidden: true }) !== null;

  it('a hold on the details line starts picking', async () => {
    const row = await dueDates();
    vi.useFakeTimers();
    press(within(row).getByTestId('task-meta'), 600);
    lift(row);
    vi.useRealTimers();
    await waitFor(() => expect(picking()).toBe(true));
  });

  it('a hold on the checkbox opens the menu and does not start picking', async () => {
    const row = await dueDates();
    const checkbox = within(row).getByRole('checkbox', { name: 'Complete Pay rent' });
    vi.useFakeTimers();
    press(checkbox, 600);
    lift(checkbox);
    vi.useRealTimers();
    expect(await screen.findByRole('menu')).toBeInTheDocument();
    expect(picking()).toBe(false);
  });
});
