// Paste attaches everywhere (Ben, 2026-12-02): the full notes editor, the quick-add bar, and the
// Android app's keyboard.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryBlobs } from '../../adapters/memory-blobs.ts';
import { createMemoryStorage } from '../../adapters/memory-storage.ts';
import { inboxList } from '../../core/lists.ts';
import { createTask } from '../../core/tasks.ts';
import { FakeShell } from '../../test/fakeShell.ts';
import { pngBytes } from '../../test/pictureBytes.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';
import { setNativeShell } from '../native/shell.ts';
import { NO_SERVER } from '../sync/syncContext.ts';
import { createSyncEngine } from '../sync/syncEngine.ts';
import { KeyboardFiles } from '../native/KeyboardFiles.tsx';
import { pasteFile } from '../native/pasteFile.ts';

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  mockViewport('desktop');
});

afterEach(() => setNativeShell(null));

/** A paste of `files` on `target`, with plain text beside them when `text`. */
function paste(target: Element, files: File[], text = false) {
  fireEvent.paste(target, {
    clipboardData: {
      files,
      items: [],
      types: text ? ['text/plain', 'Files'] : ['Files'],
      getData: (type: string) => (text && type === 'text/plain' ? 'hinge' : ''),
    },
  });
}

const screenshot = () => new File([pngBytes(640, 480)], 'image.png', { type: 'image/png' });
const quote = () => new File(['quote'], 'Gate quote.pdf', { type: 'application/pdf' });

/** The app on the Inbox, with a task to open when `title`, and the files kept on the device. */
async function start(title?: string) {
  const store = testStore();
  await store.getState().init();
  if (title) {
    store
      .getState()
      .apply((ctx, ws) => createTask(ctx, ws, { title, listId: inboxList(ws).id }).workspace);
    await store.getState().flush();
  }
  const blobs = createMemoryBlobs();
  const sync = createSyncEngine({
    transport: NO_SERVER,
    workspace: store,
    storage: createMemoryStorage(),
    blobs,
  });
  await renderApp('/inbox', store, sync);
  return { store, blobs };
}

const attachments = (store: ReturnType<typeof testStore>) =>
  store.getState().workspace!.entities.attachments.filter((each) => each.deletedAt === null);

const taskTitled = (store: ReturnType<typeof testStore>, title: string) =>
  store.getState().workspace!.entities.tasks.find((each) => each.title === title);

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('the full notes editor', () => {
  async function openFull(title: string) {
    const started = await start(title);
    await userEvent.click(await screen.findByRole('button', { name: `Open ${title}` }));
    const details = await screen.findByRole('region', { name: 'Task details' });
    await userEvent.click(within(details).getByRole('button', { name: 'Full editor' }));
    const dialog = await screen.findByRole('dialog', { name: title });
    const notes = await within(dialog).findByRole('textbox', { name: 'Notes' });
    return { ...started, details, dialog, notes };
  }

  it('attaches a picture pasted in it to the task', async () => {
    const { store, details, dialog, notes } = await openFull('Fix the gate');
    paste(notes, [screenshot()]);
    await waitFor(() => expect(attachments(store)).toHaveLength(1));
    expect(attachments(store)[0]).toMatchObject({
      taskId: taskTitled(store, 'Fix the gate')!.id,
      name: expect.stringMatching(/^Pasted image \d{4}-\d{2}-\d{2} \d{6}\.png$/),
    });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await within(details).findByRole('listitem', { name: /^Pasted image / });
  });

  it('keeps a text paste as text: nothing attaches', async () => {
    const { store, notes } = await openFull('Fix the gate');
    paste(notes, [screenshot()], true);
    await settle();
    expect(attachments(store)).toEqual([]);
  });
});

describe('the quick-add bar', () => {
  const bar = () => screen.getByRole('textbox', { name: /add task/i });
  const tile = (name: RegExp) => screen.findByRole('group', { name });

  it('holds a pasted picture beside the words, then attaches it to the task made', async () => {
    const { store, blobs } = await start();
    paste(bar(), [screenshot()]);
    await tile(/^A file to attach: Pasted image /);
    expect(attachments(store)).toEqual([]);
    await userEvent.type(bar(), 'Fix the gate{Enter}');
    await waitFor(() => expect(attachments(store)).toHaveLength(1));
    const [file] = attachments(store);
    expect(file!.taskId).toBe(taskTitled(store, 'Fix the gate')!.id);
    expect(await blobs.has(file!.sha256)).toBe(true);
    expect(screen.queryByRole('group', { name: /to attach/ })).toBeNull();
    // The next task gets nothing.
    await userEvent.type(bar(), 'Oil the hinge{Enter}');
    await waitFor(() => expect(taskTitled(store, 'Oil the hinge')).toBeDefined());
    expect(attachments(store)).toHaveLength(1);
  });

  it('keeps them waiting while there is no title to make a task from', async () => {
    const { store } = await start();
    paste(bar(), [quote(), screenshot()]);
    await tile(/^2 files to attach: Gate quote\.pdf, Pasted image /);
    await userEvent.type(bar(), '{Enter}');
    await settle();
    expect(store.getState().workspace!.entities.tasks).toHaveLength(0);
    await tile(/^2 files to attach/);
    await userEvent.type(bar(), 'Send the quote{Enter}');
    await waitFor(() => expect(attachments(store)).toHaveLength(2));
  });

  it('lets them go on Escape, and their bytes with them', async () => {
    const { store, blobs } = await start();
    const put = vi.spyOn(blobs, 'put');
    paste(bar(), [screenshot()]);
    await tile(/to attach/);
    const sha256 = put.mock.calls[0]![0];
    await userEvent.click(bar());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('group', { name: /to attach/ })).toBeNull());
    await waitFor(async () => expect(await blobs.has(sha256)).toBe(false));
    await userEvent.type(bar(), 'Fix the gate{Enter}');
    await waitFor(() => expect(taskTitled(store, 'Fix the gate')).toBeDefined());
    expect(attachments(store)).toEqual([]);
  });

  it('lets them go with the tile’s x, deleting bytes no task uses', async () => {
    const { blobs } = await start();
    const put = vi.spyOn(blobs, 'put');
    const deleted = vi.spyOn(blobs, 'delete');
    paste(bar(), [screenshot()]);
    await tile(/to attach/);
    const sha256 = put.mock.calls[0]![0];
    expect(await blobs.has(sha256)).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Remove the file' }));
    expect(screen.queryByRole('group', { name: /to attach/ })).toBeNull();
    await waitFor(() => expect(deleted).toHaveBeenCalledWith(sha256));
    expect(await blobs.has(sha256)).toBe(false);
  });

  it('keeps a text paste as text', async () => {
    const { store } = await start();
    paste(bar(), [screenshot()], true);
    await settle();
    expect(screen.queryByRole('group', { name: /to attach/ })).toBeNull();
    expect(attachments(store)).toEqual([]);
  });

  it('holds a paste in the bar for its own task, not the task open beside it', async () => {
    const { store } = await start('Fix the gate');
    await userEvent.click(await screen.findByRole('button', { name: 'Open Fix the gate' }));
    await screen.findByRole('region', { name: 'Task details' });
    paste(bar(), [screenshot()]);
    await tile(/to attach/);
    expect(attachments(store)).toEqual([]);
  });

  /** The device's storage taking a while, as a large file or a slow phone does. */
  function slowStorage(blobs: ReturnType<typeof createMemoryBlobs>) {
    const put = blobs.put.bind(blobs);
    vi.spyOn(blobs, 'put').mockImplementation(async (sha256, blob) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return put(sha256, blob);
    });
  }

  it('makes one task for Enters pressed while a paste is still read, with the file (Dev 1)', async () => {
    const { store, blobs } = await start();
    slowStorage(blobs);
    await userEvent.type(bar(), 'Fix the gate');
    paste(bar(), [screenshot()]);
    await userEvent.keyboard('{Enter}{Enter}');
    await waitFor(() => expect(attachments(store)).toHaveLength(1), { timeout: 3000 });
    await settle();
    expect(store.getState().workspace!.entities.tasks.map((each) => each.title)).toEqual([
      'Fix the gate',
    ]);
    expect(attachments(store)[0]!.taskId).toBe(taskTitled(store, 'Fix the gate')!.id);
    expect(bar()).toHaveValue('');
  });

  it('opens the task form with the file once a paste being read is held', async () => {
    const { store, blobs } = await start();
    slowStorage(blobs);
    await userEvent.type(bar(), 'Fix the gate');
    paste(bar(), [screenshot()]);
    await userEvent.click(screen.getByRole('button', { name: 'Expand into the task form' }));
    await waitFor(() => expect(attachments(store)).toHaveLength(1), { timeout: 3000 });
    expect(attachments(store)[0]!.taskId).toBe(taskTitled(store, 'Fix the gate')!.id);
  });

  it('holds the same file pasted twice once (Dev 1)', async () => {
    const { store } = await start();
    paste(bar(), [screenshot()]);
    await tile(/^A file to attach/);
    paste(bar(), [screenshot()]);
    await settle();
    await tile(/^A file to attach/);
    await userEvent.type(bar(), 'Fix the gate{Enter}');
    await waitFor(() => expect(attachments(store)).toHaveLength(1));
  });

  it('refuses a file over the size limit, and says so', async () => {
    await start();
    const big = new File([new Uint8Array(26 * 1024 * 1024)], 'Big scan.pdf', {
      type: 'application/pdf',
    });
    paste(bar(), [big]);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too large to attach (at most 25 MB): Big scan.pdf.',
    );
    expect(screen.queryByRole('group', { name: /to attach/ })).toBeNull();
  });
});

describe('the Android keyboard’s pictures', () => {
  it('attaches a picture the keyboard inserts in the task’s notes', async () => {
    const shell = new FakeShell(19);
    setNativeShell(shell);
    const { store } = await start('Fix the gate');
    render(<KeyboardFiles />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open Fix the gate' }));
    const details = await screen.findByRole('region', { name: 'Task details' });
    const notes = await within(details).findByRole('textbox', { name: 'Notes' });
    notes.focus();
    shell.keyboardInserts(new File([pngBytes(64, 64)], '', { type: 'image/gif' }));
    await waitFor(() => expect(attachments(store)).toHaveLength(1));
    expect(attachments(store)[0]!.name).toMatch(/^Pasted image .*\.gif$/);
  });

  it('holds one inserted in the quick-add bar', async () => {
    const shell = new FakeShell(19);
    setNativeShell(shell);
    await start();
    render(<KeyboardFiles />);
    screen.getByRole('textbox', { name: /add task/i }).focus();
    shell.keyboardInserts(new File([pngBytes(64, 64)], '', { type: 'image/png' }));
    await screen.findByRole('group', { name: /^A file to attach: Pasted image / });
  });

  it('leaves a field that takes no files as it was', () => {
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    expect(pasteFile(new File(['x'], '', { type: 'image/png' }))).toBe(false);
    expect(field.value).toBe('');
    field.remove();
  });
});
