import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createList, inboxList } from '../../../core/lists.ts';
import { createTask } from '../../../core/tasks.ts';
import type { WorkspaceFile } from '../../../core/types.ts';
import { mockViewport, renderApp, testStore } from '../../../test/renderApp.tsx';

const ROW = 40;
const TOP = 100;
const CANCEL = { x: 40, y: 600 };

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  mockViewport('desktop');
  // jsdom has no layout: rows stack 40 px apart from y = 100, in document order.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const rows = [...document.querySelectorAll('[data-drag-row]')];
    const box = (top: number, height: number) =>
      ({
        top,
        bottom: top + height,
        left: 240,
        right: 840,
        height,
        width: 600,
        x: 240,
        y: top,
      }) as DOMRect;
    if (this.hasAttribute('data-drag-row')) return box(TOP + rows.indexOf(this) * ROW, ROW);
    if (this.hasAttribute('data-drag-zone')) return box(TOP, rows.length * ROW);
    // The Cancel circle, bottom left.
    if (this.getAttribute('data-testid') === 'drag-cancel') {
      return { ...box(CANCEL.y - 24, 48), left: CANCEL.x - 24, right: CANCEL.x + 24, width: 48 };
    }
    return box(0, 0);
  });
});
afterEach(() => vi.restoreAllMocks());

/** "Chores" (custom order) with Wash, Dry, Fold; returns titles in order with their depth. */
async function chores() {
  const store = testStore();
  await store.getState().init();
  let listId = '';
  store.getState().apply((ctx, ws) => {
    const made = createList(ctx, ws, { name: 'Chores', color: '#CFE3A3' });
    listId = made.list.id;
    let next = made.workspace;
    for (const title of ['Wash', 'Dry', 'Fold']) {
      next = createTask(ctx, next, { title, listId }).workspace;
    }
    return next;
  });
  await store.getState().flush();
  localStorage.setItem('pecklist.listGrouping', JSON.stringify({ [listId]: 'none' }));
  await renderApp(`/lists/${listId}`, store);
  await screen.findByRole('button', { name: 'Open Fold' });
  const outline = () => {
    const ws: WorkspaceFile = store.getState().workspace!;
    const live = ws.entities.tasks.filter((task) => task.deletedAt === null);
    const depth = (id: string | null): number =>
      id ? 1 + depth(live.find((task) => task.id === id)!.parentId) : 0;
    return [...document.querySelectorAll<HTMLElement>('[data-drag-row]')].map((row) => {
      const task = live.find((each) => each.id === row.dataset.dragRow)!;
      return `${'  '.repeat(depth(task.parentId))}${task.title}`;
    });
  };
  return { store, outline };
}

/** Press on a row's title and move the pointer (window listeners, like a real drag). */
function drag(title: string, to: { x: number; y: number }) {
  const row = screen.getByRole('button', { name: `Open ${title}` });
  const rows = [...document.querySelectorAll('[data-drag-row]')];
  const start = TOP + rows.indexOf(row.closest('[data-drag-row]')!) * ROW + ROW / 2;
  fireEvent.pointerDown(row, { button: 0, clientX: 300, clientY: start, pointerType: 'mouse' });
  fireEvent.pointerMove(window, { clientX: 300, clientY: start + 10 });
  fireEvent.pointerMove(window, { clientX: to.x, clientY: to.y });
  return () => fireEvent.pointerUp(window);
}

describe('dragging tasks in a list', () => {
  it('reorders, showing where it lands', async () => {
    const { outline } = await chores();
    // Fold up above Wash.
    const release = drag('Fold', { x: 300, y: TOP + 5 });
    expect(screen.getByTestId('drop-slot')).toBeInTheDocument();
    release();
    await waitFor(() => expect(outline()).toEqual(['Fold', 'Wash', 'Dry']));
    expect(screen.queryByTestId('drop-slot')).toBeNull();
  });

  it('nests when pulled right, under the task above', async () => {
    const { outline } = await chores();
    // Dry stays in place but moves one indent to the right: Wash's subtask.
    drag('Dry', { x: 300 + 30, y: TOP + ROW + 20 })();
    await waitFor(() => expect(outline()).toEqual(['Wash', '  Dry', 'Fold']));
    // And back out.
    drag('Dry', { x: 300 - 30, y: TOP + ROW + 20 })();
    await waitFor(() => expect(outline()).toEqual(['Wash', 'Dry', 'Fold']));
  });

  it('dropped onto the middle of another task, becomes its subtask', async () => {
    const { outline } = await chores();
    // Fold onto the middle of Wash: outlined, then nested as Wash's last subtask.
    const release = drag('Fold', { x: 300, y: TOP + ROW / 2 });
    expect(screen.getByTestId('drop-onto')).toBeInTheDocument();
    expect(screen.queryByTestId('drop-slot')).toBeNull();
    release();
    await waitFor(() => expect(outline()).toEqual(['Wash', '  Fold', 'Dry']));
    expect(screen.getByText('Moved under Wash')).toBeInTheDocument();
    // Near a row's edge it is still a reorder.
    drag('Dry', { x: 300, y: TOP + 3 })();
    await waitFor(() => expect(outline()[0]).toBe('Dry'));
  });

  it('Escape calls a drag off', async () => {
    const { outline } = await chores();
    drag('Fold', { x: 300, y: TOP + 5 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('drop-slot')).toBeNull();
    fireEvent.pointerUp(window);
    expect(outline()).toEqual(['Wash', 'Dry', 'Fold']);
  });

  it('the task lifts out and the rows part where it will land, then close up', async () => {
    const { outline } = await chores();
    const li = (title: string) =>
      screen
        .getByRole('button', { name: `Open ${title}` })
        .closest<HTMLElement>('[data-drag-row]')!;
    // Lifted: its row folds away and its place stays open as the gap, so nothing moves yet.
    const release = drag('Fold', { x: 300, y: TOP + 2 * ROW + 25 });
    expect(li('Fold').style.height).toBe('0px');
    expect(li('Dry').style.paddingBottom).toBe(`${ROW}px`);
    expect(screen.getByTestId('drop-slot')).toBeInTheDocument();
    // Up above Wash: the gap opens there.
    fireEvent.pointerMove(window, { clientX: 300, clientY: TOP + 5 });
    expect(li('Wash').style.paddingTop).toBe(`${ROW}px`);
    expect(li('Dry').style.paddingBottom).toBe('');
    // Wash moved down for the gap: its top half, where it now shows, keeps the gap above it.
    fireEvent.pointerMove(window, { clientX: 300, clientY: TOP + ROW + 5 });
    expect(li('Wash').style.paddingTop).toBe(`${ROW}px`);
    // Near Wash's bottom edge as it now shows (its middle would nest), the gap moves under it.
    fireEvent.pointerMove(window, { clientX: 300, clientY: TOP + ROW + 33 });
    expect(li('Wash').style.paddingTop).toBe('');
    expect(li('Dry').style.paddingTop).toBe(`${ROW}px`);
    release();
    await waitFor(() => expect(outline()).toEqual(['Wash', 'Fold', 'Dry']));
    // Every row as it was.
    for (const title of ['Wash', 'Dry', 'Fold']) {
      expect(li(title).style.paddingTop).toBe('');
      expect(li(title).style.height).toBe('');
    }
    expect(screen.queryByTestId('drag-cancel')).toBeNull();
  });

  it('let go on Cancel, in the Undo spot, puts it back with nothing to undo', async () => {
    const { outline } = await chores();
    drag('Fold', { x: 300, y: TOP + 5 });
    const cancel = screen.getByTestId('drag-cancel');
    expect(cancel).toHaveTextContent('Cancel');
    expect(cancel).not.toHaveAttribute('data-hot');
    // Onto the circle: it lights up and the gap goes back where Fold was.
    fireEvent.pointerMove(window, { clientX: CANCEL.x + 10, clientY: CANCEL.y - 10 });
    expect(screen.getByTestId('drag-cancel')).toHaveAttribute('data-hot', 'true');
    expect(screen.getByTestId('drop-home')).toBeInTheDocument();
    expect(screen.queryByTestId('drop-slot')).toBeNull();
    fireEvent.pointerUp(window);
    expect(screen.queryByTestId('drag-cancel')).toBeNull();
    expect(outline()).toEqual(['Wash', 'Dry', 'Fold']);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    // Off it again before letting go, the drag goes on as usual.
    const release = drag('Fold', { x: 300, y: TOP + 5 });
    fireEvent.pointerMove(window, { clientX: CANCEL.x, clientY: CANCEL.y });
    fireEvent.pointerMove(window, { clientX: 300, clientY: TOP + 5 });
    expect(screen.getByTestId('drag-cancel')).not.toHaveAttribute('data-hot');
    release();
    await waitFor(() => expect(outline()).toEqual(['Fold', 'Wash', 'Dry']));
  });

  it('a click without moving still opens the task', async () => {
    await chores();
    await userEvent.click(screen.getByRole('button', { name: 'Open Dry' }));
    expect(await screen.findByRole('region', { name: 'Task details' })).toBeInTheDocument();
  });

  it('drops onto a list in the sidebar', async () => {
    const { store } = await chores();
    const inbox = () => inboxList(store.getState().workspace!).id;
    const drawer = within(screen.getAllByRole('navigation')[0]!)
      .getByText('Mess Drawer')
      .closest<HTMLElement>('[data-drop-list]')!;
    document.elementFromPoint = (x: number) => (x < 200 ? drawer : null);
    drag('Wash', { x: 100, y: 300 })();
    await waitFor(() =>
      expect(
        store.getState().workspace!.entities.tasks.find((task) => task.title === 'Wash')!.listId,
      ).toBe(inbox()),
    );
  });

  it('Alt+arrows move from the keyboard', async () => {
    const { outline } = await chores();
    screen.getByRole('button', { name: 'Open Fold' }).focus();
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(outline()).toEqual(['Wash', 'Fold', 'Dry']);
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
    expect(outline()).toEqual(['Wash', '  Fold', 'Dry']);
  });
});

/** "Chores" in its own order from `titles`; a title starting with two spaces is a subtask of the one above. */
async function listOf(titles: string[]) {
  const store = testStore();
  await store.getState().init();
  let listId = '';
  store.getState().apply((ctx, ws) => {
    const made = createList(ctx, ws, { name: 'Chores', color: '#CFE3A3' });
    listId = made.list.id;
    let next = made.workspace;
    let parentId: string | undefined;
    for (const title of titles) {
      const sub = title.startsWith('  ');
      const created = createTask(ctx, next, {
        title: title.trim(),
        listId,
        ...(sub && parentId ? { parentId } : {}),
      });
      next = created.workspace;
      if (!sub) parentId = created.task.id;
    }
    return next;
  });
  await store.getState().flush();
  localStorage.setItem('pecklist.listGrouping', JSON.stringify({ [listId]: 'none' }));
  await renderApp(`/lists/${listId}`, store);
  await screen.findByRole('button', { name: `Open ${titles[titles.length - 1]!.trim()}` });
  const outline = () => {
    const ws: WorkspaceFile = store.getState().workspace!;
    const live = ws.entities.tasks.filter((task) => task.deletedAt === null);
    const depth = (id: string | null): number =>
      id ? 1 + depth(live.find((task) => task.id === id)!.parentId) : 0;
    return [...document.querySelectorAll<HTMLElement>('[data-drag-row]')].map((row) => {
      const task = live.find((each) => each.id === row.dataset.dragRow)!;
      return `${'  '.repeat(depth(task.parentId))}${task.title}`;
    });
  };
  return { outline };
}

/**
 * A drag through `path` (each point as the rows show while dragging), by mouse or by a finger
 * held first, then let go. Returns what showed at each point: an outlined task, and which row
 * held the gap.
 */
function dragThrough(title: string, path: { x: number; y: number }[], input: 'mouse' | 'touch') {
  const row = screen.getByRole('button', { name: `Open ${title}` });
  const rows = [...document.querySelectorAll('[data-drag-row]')];
  const start = { x: 300, y: TOP + rows.indexOf(row.closest('[data-drag-row]')!) * ROW + ROW / 2 };
  const gapRow = () =>
    [...document.querySelectorAll<HTMLElement>('[data-drag-row]')]
      .filter((each) => each.style.paddingTop || each.style.paddingBottom)
      .map((each) => each.querySelector('[data-row-title]')?.textContent?.trim());
  const seen: {
    onto: boolean;
    gap: (string | undefined)[];
    slot: boolean;
    home: boolean;
    hot: boolean;
  }[] = [];
  const at = { pointerType: input, pointerId: 7 };
  const moveTo = (point: { x: number; y: number }) => {
    const client = { clientX: point.x, clientY: point.y };
    if (input === 'touch') fireEvent.touchMove(document, { touches: [client] });
    fireEvent.pointerMove(window, { ...at, ...client });
  };
  if (input === 'touch') vi.useFakeTimers();
  fireEvent.pointerDown(row, { ...at, button: 0, clientX: start.x, clientY: start.y });
  if (input === 'touch') act(() => vi.advanceTimersByTime(600));
  moveTo({ x: start.x, y: start.y + 10 });
  for (const point of path) {
    moveTo(point);
    seen.push({
      onto: screen.queryByTestId('drop-onto') !== null,
      gap: gapRow(),
      slot: screen.queryByTestId('drop-slot') !== null,
      home: screen.queryByTestId('drop-home') !== null,
      hot: screen.queryByTestId('drag-cancel')?.hasAttribute('data-hot') ?? false,
    });
  }
  fireEvent.pointerUp(window, at);
  if (input === 'touch') {
    fireEvent.touchEnd(document, { changedTouches: [{ clientX: 0, clientY: 0 }] });
    vi.useRealTimers();
  }
  return seen;
}

// 0.18.0 (Ben): no dragging a task into a subtask, nor a subtask out of its parent. Over the
// middle of a task the gap closed, the rows below slid up one under a still finger, and the drop
// went to whatever row was there instead.
describe.each(['mouse', 'touch'] as const)('nesting and un-nesting by %s', (input) => {
  it('onto the middle of a task below the gap, it nests there and nothing moves meanwhile', async () => {
    const { outline } = await listOf(['Wash', 'Dry', 'Fold']);
    // As the rows show while Wash is dragged: its gap, then Dry, then Fold at 180-220.
    const seen = dragThrough(
      'Wash',
      [
        { x: 300, y: TOP + 2 * ROW + ROW / 2 },
        { x: 300, y: TOP + 2 * ROW + ROW / 2 + 2 },
      ],
      input,
    );
    // Fold outlined, and the gap still above Dry, where it was (no row moved under the finger).
    expect(seen).toMatchObject([
      { onto: true, gap: ['Dry'] },
      { onto: true, gap: ['Dry'] },
    ]);
    await waitFor(() => expect(outline()).toEqual(['Dry', 'Fold', '  Wash']));
  });

  it('a subtask dragged over a task and out between two others leaves its parent there', async () => {
    const { outline } = await listOf(['Wash', '  Dry', 'Fold', 'Tidy']);
    // While Dry is dragged: Wash, its gap, Fold at 180-220, Tidy at 220-260. Over Fold's middle,
    // then pulled left to just under Fold.
    dragThrough(
      'Dry',
      [
        { x: 300, y: TOP + 2 * ROW + ROW / 2 },
        { x: 300 - 30, y: TOP + 3 * ROW + 2 },
      ],
      input,
    );
    await waitFor(() => expect(outline()).toEqual(['Wash', 'Fold', 'Dry', 'Tidy']));
  });

  it('pulled right under the task above, it nests; pulled left, it comes back out', async () => {
    const { outline } = await listOf(['Wash', 'Dry', 'Fold']);
    dragThrough('Dry', [{ x: 300 + 30, y: TOP + ROW + 22 }], input);
    await waitFor(() => expect(outline()).toEqual(['Wash', '  Dry', 'Fold']));
    // A real move: Undo shows.
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    dragThrough('Dry', [{ x: 300 - 30, y: TOP + ROW + 22 }], input);
    await waitFor(() => expect(outline()).toEqual(['Wash', 'Dry', 'Fold']));
  });

  it('a subtask dragged under another task becomes its subtask', async () => {
    const { outline } = await listOf(['Wash', '  Dry', 'Fold', '  Iron']);
    // While Dry is dragged: Wash, its gap, Fold, Iron at 220-260. Near Iron's lower edge.
    dragThrough('Dry', [{ x: 300, y: TOP + 3 * ROW + 35 }], input);
    await waitFor(() => expect(outline()).toEqual(['Wash', 'Fold', '  Iron', '  Dry']));
  });

  it("a task's subtasks move with it", async () => {
    const { outline } = await listOf(['Wash', '  Dry', 'Fold']);
    // Wash lifts out with Dry, its place stays open (one row), Fold under it at 140-180.
    dragThrough('Wash', [{ x: 300, y: TOP + 2 * ROW - 2 }], input);
    await waitFor(() => expect(outline()).toEqual(['Fold', 'Wash', '  Dry']));
  });

  it('the gap opens where it will land, and it lands there', async () => {
    const { outline } = await listOf(['Wash', 'Dry', 'Fold']);
    const seen = dragThrough('Fold', [{ x: 300, y: TOP + 5 }], input);
    expect(seen).toMatchObject([{ slot: true, home: false, gap: ['Wash'] }]);
    await waitFor(() => expect(outline()).toEqual(['Fold', 'Wash', 'Dry']));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('let go on Cancel: the gap goes home, nothing changes, no Undo', async () => {
    const { outline } = await listOf(['Wash', 'Dry', 'Fold']);
    const seen = dragThrough('Fold', [{ x: 300, y: TOP + 5 }, CANCEL], input);
    expect(seen[1]).toMatchObject({ hot: true, home: true, slot: false });
    expect(outline()).toEqual(['Wash', 'Dry', 'Fold']);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });
});
