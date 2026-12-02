import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryBlobs } from '../../adapters/memory-blobs.ts';
import { createMemoryStorage } from '../../adapters/memory-storage.ts';
import { addAttachment } from '../../core/attachments.ts';
import { putEntity } from '../../core/collections.ts';
import { createList, inboxList } from '../../core/lists.ts';
import { createEntity } from '../../core/ops.ts';
import { createTask } from '../../core/tasks.ts';
import type { ListMember } from '../../core/types.ts';
import { avifBytes, pngBytes } from '../../test/pictureBytes.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';
import { NO_SERVER } from '../sync/syncContext.ts';
import { createSyncEngine } from '../sync/syncEngine.ts';
import { hashFile, limitThumbnails } from './fileStore.ts';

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
  const { unmount } = await renderApp('/inbox', store);
  await userEvent.click(await screen.findByRole('button', { name: `Open ${title}` }));
  const details = await screen.findByRole('region', { name: 'Task details' });
  return { store, details, unmount };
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

describe('opening a picture too large to decode (H1 follow-up, 2026-12-02)', () => {
  /** Downloads started, by name: a link's click, as other files open. */
  function downloads() {
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    return names;
  }
  afterEach(() => vi.restoreAllMocks());

  /** Pastes `file` on the open task and waits for its tile to settle. */
  async function pasted(details: HTMLElement, file: File, settled: (tile: HTMLElement) => unknown) {
    paste(within(details).getByRole('textbox', { name: 'Title' }), [file]);
    const tile = await within(details).findByRole('listitem', {
      name: new RegExp(`^${file.name}, `),
    });
    await waitFor(() => settled(tile));
    return tile;
  }

  it('opens it as a file, a download, never decoded in the viewer', async () => {
    const started = downloads();
    const { details } = await openTask('Oil the hinge');
    const bomb = new File([pngBytes(30001, 30000)], 'bomb.png', { type: 'image/png' });
    const tile = await pasted(details, bomb, (each) => within(each).getByText('45 B'));
    // The viewer never opens, not even for a moment: the tile's own check already said.
    let dialogs = 0;
    const watch = new MutationObserver(() => {
      if (document.querySelector('[role="dialog"]')) dialogs += 1;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    await userEvent.click(within(tile).getByRole('button', { name: 'Open bomb.png' }));
    await waitFor(() => expect(started).toEqual(['bomb.png']));
    watch.disconnect();
    expect(dialogs).toBe(0);
  });

  it('checks again in the viewer when its tile had not: it closes and downloads', async () => {
    const started = downloads();
    const bytes = pngBytes(30002, 30000);
    const sha256 = await hashFile(new Blob([bytes]));
    const store = testStore();
    await store.getState().init();
    store.getState().apply((ctx, ws) => {
      const made = createTask(ctx, ws, { title: 'Sand the door', listId: inboxList(ws).id });
      // Over 5 MB (as stored) and only on the server: its tile reads no header for a thumbnail.
      return addAttachment(ctx, made.workspace, {
        taskId: made.task.id,
        name: 'door.png',
        size: 6 * 1024 * 1024,
        mime: 'image/png',
        sha256,
      }).workspace;
    });
    await store.getState().flush();
    const blobs = createMemoryBlobs();
    const sync = createSyncEngine({
      transport: NO_SERVER,
      workspace: store,
      storage: createMemoryStorage(),
      blobs,
    });
    await renderApp('/inbox', store, sync);
    await userEvent.click(await screen.findByRole('button', { name: 'Open Sand the door' }));
    const details = await screen.findByRole('region', { name: 'Task details' });
    const tile = await within(details).findByRole('listitem', { name: 'door.png, 6.0 MB' });
    await within(tile).findByText('6.0 MB');
    // Its bytes come now, as from the server when the picture is opened.
    await blobs.put(sha256, new Blob([bytes], { type: 'image/png' }));
    await userEvent.click(within(tile).getByRole('button', { name: 'Open door.png' }));
    await waitFor(() => expect(started).toEqual(['door.png']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('still opens a normal picture large, in the viewer', async () => {
    const started = downloads();
    const { details } = await openTask('Wax the floor');
    const photo = new File([pngBytes(642, 480)], 'floor.png', { type: 'image/png' });
    const tile = await pasted(details, photo, (each) =>
      expect(each.querySelector('img')).not.toBeNull(),
    );
    await userEvent.click(within(tile).getByRole('button', { name: 'Open floor.png' }));
    const viewer = await screen.findByRole('dialog');
    expect(await within(viewer).findByRole('img', { name: 'floor.png' })).toBeInTheDocument();
    expect(started).toEqual([]);
  });
});

describe('thumbnails a tile shows stay until it goes (H1 follow-up, 2026-12-02)', () => {
  afterEach(() => {
    limitThumbnails();
    vi.restoreAllMocks();
  });

  it('keeps every thumbnail on screen past the cap, and lets them go once none shows', async () => {
    // A cap of 1 (300 in the app), and URLs told apart so a revoke can be seen.
    limitThumbnails(1);
    let made = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      made += 1;
      // Tiles letting go of what they show make thumbnails over and over: fail now, not hang.
      if (made > 50) throw new Error('thumbnails made again and again');
      return `blob:t${made}`;
    });
    const revoked: string[] = [];
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void revoked.push(url));
    const { details, unmount } = await openTask('Hang the picture');
    for (const width of [643, 644, 645]) {
      paste(within(details).getByRole('textbox', { name: 'Title' }), [
        new File([pngBytes(width, 480)], `p${width}.png`, { type: 'image/png' }),
      ]);
      await within(details).findByRole('listitem', { name: new RegExp(`^p${width}\\.png, `) });
    }
    const shown = () =>
      within(details)
        .queryAllByRole('listitem')
        .map((tile) => tile.querySelector('img')?.getAttribute('src'))
        .filter(Boolean);
    await waitFor(() => expect(shown()).toHaveLength(3));
    // Three on screen, over the cap of 1: none shown is revoked.
    expect(revoked.filter((url) => shown().includes(url))).toEqual([]);
    const thumbnails = shown() as string[];
    // The task closes: nothing shows them, and all but the cap's one go.
    unmount();
    await waitFor(() => expect(revoked.filter((url) => thumbnails.includes(url))).toHaveLength(2));
  });
});
