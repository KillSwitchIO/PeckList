import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addAttachment } from '../../core/attachments.ts';
import { putEntity } from '../../core/collections.ts';
import { createList, inboxList } from '../../core/lists.ts';
import { createEntity } from '../../core/ops.ts';
import { createTask } from '../../core/tasks.ts';
import type { ListMember } from '../../core/types.ts';
import { avifBytes, pngBytes } from '../../test/pictureBytes.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';

const SAM = '01JBSAM0000000000000000002';

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  mockViewport('desktop');
});

/**
 * A paste of `files` on `target`, with plain text (`text`), or with the HTML <img> a browser's
 * "Copy image" puts beside the picture (`html`).
 */
function paste(target: Element, files: File[], also: 'text' | 'html' | null = null) {
  const html = '<img src="https://example.com/hinge.png">';
  fireEvent.paste(target, {
    clipboardData: {
      files,
      items: [],
      types:
        also === 'text'
          ? ['text/plain', 'Files']
          : also === 'html'
            ? ['text/html', 'Files']
            : ['Files'],
      getData: (type: string) =>
        also === 'text' && type === 'text/plain'
          ? 'hinge'
          : also === 'html' && type === 'text/html'
            ? html
            : '',
    },
  });
}

const screenshot = () => new File([pngBytes(640, 480)], 'image.png', { type: 'image/png' });

async function openTask(title: string) {
  const store = testStore();
  await store.getState().init();
  store
    .getState()
    .apply((ctx, ws) => createTask(ctx, ws, { title, listId: inboxList(ws).id }).workspace);
  await store.getState().flush();
  await renderApp('/inbox', store);
  await userEvent.click(await screen.findByRole('button', { name: `Open ${title}` }));
  const details = await screen.findByRole('region', { name: 'Task details' });
  return { store, details };
}

const names = (store: ReturnType<typeof testStore>) =>
  store.getState().workspace!.entities.attachments.map((each) => each.name);

describe('pasting files on a task (Ben, 2026-12-01)', () => {
  it('attaches a pasted screenshot as "Pasted image ..." and shows it', async () => {
    const { store, details } = await openTask('Fix the gate');
    paste(within(details).getByRole('textbox', { name: 'Title' }), [screenshot()]);
    const files = await within(details).findByRole('region', { name: 'Files' });
    const tile = await within(files).findByRole('listitem', { name: /^Pasted image / });
    expect(tile).toHaveAccessibleName(/^Pasted image \d{4}-\d{2}-\d{2} \d{6}\.png, 45 B$/);
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'blob:test'));
    expect(names(store)).toHaveLength(1);
  });

  it('keeps a text paste in a text box: nothing attaches', async () => {
    const { store, details } = await openTask('Fix the gate');
    paste(within(details).getByRole('textbox', { name: 'Title' }), [screenshot()], 'text');
    // Give an attach the time it would take.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(names(store)).toEqual([]);
  });

  it('attaches a "Copy image" pasted in the notes, which the editor would swallow (Dev 1)', async () => {
    const { store, details } = await openTask('Fix the gate');
    const notes = await within(details).findByRole('textbox', { name: 'Notes' });
    paste(notes, [screenshot()], 'html');
    await within(details).findByRole('listitem', { name: /^Pasted image / });
    expect(names(store)).toHaveLength(1);
  });

  it('attaches on the page with nothing focused, and keeps a file’s own name', async () => {
    const { store, details } = await openTask('Fix the gate');
    (document.activeElement as HTMLElement | null)?.blur();
    paste(document.body, [new File(['quote'], 'Gate quote.pdf', { type: 'application/pdf' })]);
    await within(details).findByRole('listitem', { name: 'Gate quote.pdf, 5 B' });
    expect(names(store)).toEqual(['Gate quote.pdf']);
  });

  it('leaves pastes in other panes to them, such as the add bar (it holds its own)', async () => {
    const { store } = await openTask('Fix the gate');
    paste(screen.getByRole('textbox', { name: /add task/i }), [screenshot()]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(names(store)).toEqual([]);
  });

  it('does nothing new on a task I can only view', async () => {
    const store = testStore();
    await store.getState().init();
    let listId = '';
    store.getState().apply((ctx, ws) => {
      const created = createList(ctx, ws, { name: 'Garden', color: '#CFE3A3' });
      const list = { ...created.list, createdBy: SAM, visibility: 'shared' as const };
      listId = list.id;
      const task = createTask(ctx, putEntity(created.workspace, 'lists', list), {
        title: 'Fix fence',
        listId,
      });
      const member = createEntity<ListMember>(ctx, {
        listId,
        principal: `user:${ctx.userId}`,
        role: 'viewer',
      });
      return putEntity(task.workspace, 'listMembers', member);
    });
    await store.getState().flush();
    await renderApp(`/lists/${listId}`, store);
    await userEvent.click(await screen.findByRole('button', { name: 'Open Fix fence' }));
    const details = await screen.findByRole('region', { name: 'Task details' });
    paste(within(details).getByRole('textbox', { name: 'Title' }), [screenshot()]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(names(store)).toEqual([]);
  });
});

describe('thumbnails of large pictures (2026-12-01)', () => {
  it('draws no thumbnail for a large picture only the server has: a file tile instead', async () => {
    const store = testStore();
    await store.getState().init();
    store.getState().apply((ctx, ws) => {
      const made = createTask(ctx, ws, { title: 'Paint the fence', listId: inboxList(ws).id });
      return addAttachment(ctx, made.workspace, {
        taskId: made.task.id,
        name: 'camera.jpg',
        size: 6 * 1024 * 1024,
        mime: 'image/jpeg',
        // Bytes no other test here uses: thumbnails are kept by file for the visit.
        sha256: 'c4' + '0'.repeat(62),
      }).workspace;
    });
    await store.getState().flush();
    await renderApp('/inbox', store);
    await userEvent.click(await screen.findByRole('button', { name: 'Open Paint the fence' }));
    const details = await screen.findByRole('region', { name: 'Task details' });
    const tile = await within(details).findByRole('listitem', { name: 'camera.jpg, 6.0 MB' });
    // Its name and size, as other files show: not "Not available", and no picture fetched.
    await within(tile).findByText('6.0 MB');
    expect(tile.querySelector('img')).toBeNull();
  });

  it('draws none for a picture declaring 30000 x 30000: a file tile, the page left alone', async () => {
    const { details } = await openTask('Fix the gate');
    const bomb = new File([pngBytes(30000, 30000)], 'huge.png', { type: 'image/png' });
    paste(within(details).getByRole('textbox', { name: 'Title' }), [bomb]);
    const tile = await within(details).findByRole('listitem', { name: 'huge.png, 45 B' });
    // Its name and size, as other files show (Security H1): never decoded for a thumbnail.
    await within(tile).findByText('45 B');
    expect(tile.querySelector('img')).toBeNull();
    // An AVIF, whatever size it says, shows as a file too (Security recheck).
    const avif = new File([avifBytes([[100, 100]])], 'small.avif', { type: 'image/avif' });
    paste(within(details).getByRole('textbox', { name: 'Title' }), [avif]);
    const avifTile = await within(details).findByRole('listitem', { name: /^small\.avif, / });
    await waitFor(() => expect(avifTile.querySelector('svg')).not.toBeNull());
    expect(avifTile.querySelector('img')).toBeNull();
  });
});
