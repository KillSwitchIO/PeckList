import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inboxList } from '../../core/lists.ts';
import { createTask } from '../../core/tasks.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';

// Ben, 0.16.0-rc.4: "when I right click on the task name, with the task open, it opens the right
// click menu when it should not". The open task's text fields keep the browser's or phone's own
// menu (cut, copy, paste); the task's menu stays on its row and the details' actions button.

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});
afterEach(() => vi.useRealTimers());

async function openTask(title: string, subtask?: string) {
  const store = testStore();
  await store.getState().init();
  store.getState().apply((ctx, ws) => {
    const listId = inboxList(ws).id;
    const made = createTask(ctx, ws, { title, listId });
    return subtask
      ? createTask(ctx, made.workspace, { title: subtask, listId, parentId: made.task.id })
          .workspace
      : made.workspace;
  });
  await store.getState().flush();
  await renderApp('/inbox', store);
  const row = await screen.findByRole('button', { name: `Open ${title}` });
  await userEvent.click(row);
  const details = await screen.findByRole('region', { name: 'Task details' });
  return { row, details };
}

/** A right-click at a point: true when nothing stopped the browser's own menu. */
const rightClick = (element: Element) =>
  fireEvent.contextMenu(element, { clientX: 20, clientY: 20, button: 2 });

/** A finger held still on `element` for a second, then lifted (as holdMenu.ui.test.tsx). */
function hold(element: Element) {
  fireEvent.pointerDown(element, {
    button: 0,
    pointerType: 'touch',
    pointerId: 9,
    clientX: 20,
    clientY: 20,
  });
  act(() => vi.advanceTimersByTime(1000));
  fireEvent.pointerUp(window, { pointerType: 'touch', pointerId: 9, clientX: 20, clientY: 20 });
  fireEvent.pointerUp(element, { pointerType: 'touch', pointerId: 9, clientX: 20, clientY: 20 });
}

describe("an open task's text fields keep their own menu", () => {
  it('on a desktop, right-clicking the title, notes or a comment opens no task menu', async () => {
    mockViewport('desktop');
    const { row, details } = await openTask('Paint the shed');
    const title = within(details).getByRole('textbox', { name: 'Title' });
    expect(rightClick(title)).toBe(true);
    const notes = await within(details).findByRole('textbox', { name: 'Notes' });
    expect(rightClick(notes)).toBe(true);
    expect(rightClick(within(details).getByRole('textbox', { name: /Add a comment/ }))).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();

    // The same right-click on the task's row still opens its menu.
    expect(rightClick(row)).toBe(false);
    expect(await screen.findByRole('menu')).toBeInTheDocument();
  });

  it('on a phone, holding the title opens no task menu; holding the checkbox still does', async () => {
    mockViewport('phone');
    const { details } = await openTask('Water the roses');
    const title = within(details).getByRole('textbox', { name: 'Title' });
    vi.useFakeTimers();
    hold(title);
    // A phone sends a context menu event on a long press too: the phone's own menu takes it.
    expect(rightClick(title)).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();

    // The details' checkbox, held, still opens the task's menu: the hold reaches this screen.
    hold(within(details).getByRole('checkbox', { name: 'Complete Water the roses' }));
    vi.useRealTimers();
    await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());
  });

  it("a subtask's title on its line keeps its own menu; the line's checkbox opens the subtask's", async () => {
    mockViewport('phone');
    const { details } = await openTask('Plan trip', 'Pack');
    const line = within(details).getByRole('region', { name: 'Subtasks' });
    const title = within(line).getByRole('textbox', { name: 'Subtask title' });
    expect(rightClick(title)).toBe(true);
    vi.useFakeTimers();
    hold(title);
    expect(screen.queryByRole('menu')).toBeNull();

    hold(within(line).getByRole('checkbox', { name: 'Complete Pack' }));
    vi.useRealTimers();
    await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());
  });

  it("on a desktop, right-clicking a subtask line's checkbox still opens the subtask's menu", async () => {
    mockViewport('desktop');
    const { details } = await openTask('Plan trip', 'Pack');
    const line = within(details).getByRole('region', { name: 'Subtasks' });
    expect(rightClick(within(line).getByRole('checkbox', { name: 'Complete Pack' }))).toBe(false);
    expect(await screen.findByRole('menu')).toBeInTheDocument();
  });
});
