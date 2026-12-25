import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inboxList } from '../../core/lists.ts';
import { createTask } from '../../core/tasks.ts';
import { holdClock } from '../../test/holdClock.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  mockViewport('desktop');
});

afterEach(() => {
  vi.useRealTimers();
});

async function inboxWith(...titles: string[]) {
  const store = testStore();
  await renderApp('/inbox', store);
  store.getState().apply((ctx, ws) => {
    let next = ws;
    for (const title of titles) {
      next = createTask(ctx, next, { title, listId: inboxList(next).id }).workspace;
    }
    return next;
  });
  await screen.findByRole('button', { name: `Open ${titles[0]!}` });
  const task = (title: string) =>
    store.getState().workspace!.entities.tasks.find((each) => each.title === title)!;
  return { task };
}

describe('keyboard shortcuts', () => {
  it('? lists them; G then a key goes places', async () => {
    await inboxWith('Mow');
    await userEvent.keyboard('?');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(dialog).getByText('Add a task')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await userEvent.keyboard('gt');
    expect(await screen.findByRole('heading', { level: 1, name: 'Today' })).toBeInTheDocument();
    await userEvent.keyboard('gs');
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  });

  it('Q focuses adding a task; letters typed there stay text', async () => {
    await inboxWith('Mow');
    await userEvent.keyboard('q');
    const field = screen.getByRole('textbox', { name: /Add task/ });
    expect(field).toHaveFocus();
    await userEvent.keyboard('gt');
    expect(field).toHaveValue('gt');
    expect(screen.getByRole('heading', { level: 1, name: 'Mess Drawer' })).toBeInTheDocument();
  });

  // A key held down repeats: D made dozens of copies and Space flipped done at the repeat rate.
  it('a held key acts once', async () => {
    await inboxWith('Mow');
    await userEvent.keyboard('j');
    await screen.findByRole('region', { name: 'Task details' });
    const count = () => screen.getAllByRole('button', { name: /^Open Mow/ }).length;
    const before = count();
    fireEvent.keyDown(document.activeElement!, { key: 'd' });
    for (let held = 0; held < 5; held++)
      fireEvent.keyDown(document.activeElement!, { key: 'd', repeat: true });
    await waitFor(() => expect(count()).toBe(before + 1));
  });

  it('J and K step through tasks; Space completes, E edits, Delete trashes', async () => {
    const { task } = await inboxWith('Mow', 'Rake', 'Weed');
    await userEvent.keyboard('j');
    expect(await screen.findByRole('region', { name: 'Task details' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Mow' })).toHaveFocus();
    await userEvent.keyboard('j');
    expect(screen.getByRole('button', { name: 'Open Rake' })).toHaveFocus();
    await userEvent.keyboard('k');
    expect(screen.getByRole('button', { name: 'Open Mow' })).toHaveFocus();

    await userEvent.keyboard(' ');
    expect(task('Mow').status).toBe('done');
    await userEvent.keyboard(' ');
    expect(task('Mow').status).toBe('open');

    await userEvent.keyboard('e');
    const details = screen.getByRole('region', { name: 'Task details' });
    expect(within(details).getByRole('textbox', { name: 'Title' })).toHaveFocus();
    // Escape leaves the title and closes the details; J picks the first task again.
    await userEvent.keyboard('{Escape}');
    await userEvent.keyboard('j');

    await userEvent.keyboard('{Delete}');
    expect(task('Mow').deletedAt).not.toBeNull();
    expect(await screen.findByText('Task deleted')).toBeInTheDocument();
  });

  it('beside the details drawer of a mid-size screen, the row shortcuts still work', async () => {
    // QA (Edge and Firefox, 2026-11-21): below 1200 px the details open as a drawer that takes
    // focus, and J, Space and Delete did nothing there.
    mockViewport('tablet');
    const { task } = await inboxWith('Mow', 'Rake', 'Weed');
    const shown = () =>
      within(screen.getByRole('region', { name: 'Task details' })).getByRole('textbox', {
        name: 'Title',
      });
    await userEvent.keyboard('j');
    await waitFor(() => expect(shown()).toHaveValue('Mow'));
    await userEvent.keyboard('j');
    await waitFor(() => expect(shown()).toHaveValue('Rake'));

    await userEvent.keyboard(' ');
    expect(task('Rake').status).toBe('done');
    await userEvent.keyboard(' ');
    expect(task('Rake').status).toBe('open');

    // Typed in the drawer's own fields, they stay text.
    const title = shown();
    title.focus();
    await userEvent.keyboard('{End} j{Delete}');
    expect(title).toHaveValue('Rake j');
    expect(task('Rake').status).toBe('open');
    expect(task('Rake').deletedAt ?? null).toBeNull();
    expect(shown()).toHaveValue('Rake j');

    // Off the field, Delete trashes the open task again.
    (document.activeElement as HTMLElement).blur();
    await userEvent.keyboard('{Delete}');
    await waitFor(() => expect(task('Rake j').deletedAt).not.toBeNull());
  });

  it('Enter on a row takes the keyboard into the details, and closing gives the row it back', async () => {
    // QA's keyboard pass (2026-11-20): it fell to the page both ways, on every engine.
    await inboxWith('Mow', 'Rake');
    const mow = screen.getByRole('button', { name: 'Open Mow' });
    mow.focus();
    // Each opening counts as by keyboard however long the runner takes to draw the details.
    let release = holdClock();
    await userEvent.keyboard('{Enter}');
    const details = await screen.findByRole('region', { name: 'Task details' });
    release();
    const title = within(details).getByRole('textbox', { name: 'Title' });
    await waitFor(() => expect(title).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Task details' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Open Mow' })).toHaveFocus();

    // Space opens it too; the close button gives the row back as well.
    release = holdClock();
    await userEvent.keyboard(' ');
    const again = await screen.findByRole('region', { name: 'Task details' });
    release();
    await waitFor(() =>
      expect(within(again).getByRole('textbox', { name: 'Title' })).toHaveFocus(),
    );
    await userEvent.click(within(again).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Task details' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Open Mow' })).toHaveFocus();

    // A pointer leaves the keyboard alone: on a phone a focused title brings the keyboard up.
    await userEvent.click(screen.getByRole('button', { name: 'Open Rake' }));
    const rake = await screen.findByRole('region', { name: 'Task details' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(within(rake).getByRole('textbox', { name: 'Title' })).not.toHaveFocus();
  });
});
