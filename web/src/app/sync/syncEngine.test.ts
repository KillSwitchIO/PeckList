import { waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAjvValidator } from '../../adapters/ajv-validator.ts';
import { createMemoryStorage } from '../../adapters/memory-storage.ts';
import { createUlidGenerator } from '../../adapters/ulid-ids.ts';
import { addAttachment } from '../../core/attachments.ts';
import { sha256Hex } from '../../core/sha256.ts';
import { addComment } from '../../core/comments.ts';
import type { SyncChange } from '../../core/sync.ts';
import { createTask, deleteTask, restoreTask, updateTask } from '../../core/tasks.ts';
import type { WorkspaceFile } from '../../core/types.ts';
import { FakeBackend } from '../../test/fakeTransport.ts';
import { SyncFailure } from '../../ports/sync.ts';
import { createWorkspaceStore, type WorkspaceStore } from '../store/workspaceStore.ts';
import { serializeWorkspace } from '../../core/workspace.ts';
import {
  createSyncEngine,
  FIRST_LOAD_RETRY_MAX_MS,
  FIRST_LOAD_RETRY_MS,
  STALE_SYNC_MS,
  type SyncEngine,
  type SyncEngineDependencies,
} from './syncEngine.ts';

const engines: SyncEngine[] = [];
afterEach(() => {
  for (const engine of engines.splice(0)) engine.getState().stop();
});

let clock = Date.UTC(2026, 9, 21, 9);

async function device(
  backend: FakeBackend,
  node: string,
  {
    saveDelayMs = 0,
    storage = createMemoryStorage(),
    ...options
  }: Partial<Pick<SyncEngineDependencies, 'readOnly' | 'phoneTasks' | 'deviceZone'>> & {
    /** How long the workspace waits before it saves itself (the app's is 400 ms). */
    saveDelayMs?: number;
    /** Another device's storage: the same device opened again, as after a reload. */
    storage?: ReturnType<typeof createMemoryStorage>;
  } = {},
) {
  const store = createWorkspaceStore({
    storage,
    validator: createAjvValidator(),
    ids: createUlidGenerator(),
    node,
    // Each device's clock moves on; a second apart per change.
    now: () => (clock += 1000),
    saveDelayMs,
  });
  await store.getState().init();
  const transport = backend.device();
  transport.device = node;
  const engine = createSyncEngine({
    transport,
    device: node,
    workspace: store,
    storage,
    debounceMs: 60_000,
    intervalMs: 600_000,
    ...options,
  });
  engines.push(engine);
  return { store, storage, transport, engine };
}

const titles = (store: WorkspaceStore) =>
  store
    .getState()
    .workspace!.entities.tasks.filter((task) => task.deletedAt === null)
    .map((task) => task.title)
    .sort();

const inboxOf = (workspace: WorkspaceFile) =>
  workspace.entities.lists.find((list) => list.isInbox)!.id;

function addTask(store: WorkspaceStore, title: string): string {
  let id = '';
  store.getState().apply((ctx, ws) => {
    const result = createTask(ctx, ws, { title, listId: inboxOf(ws) });
    id = result.task.id;
    return result.workspace;
  });
  return id;
}

describe('sync engine', () => {
  it('stays out of the way without a server', async () => {
    vi.useFakeTimers();
    const backend = new FakeBackend();
    const { engine, transport } = await device(backend, 'dev1');
    try {
      const info = vi.fn(() => Promise.resolve(null));
      transport.info = info;
      await engine.getState().start();
      expect(engine.getState().phase).toBe('standalone');
      // No PeckList server here: nothing to ask again.
      await vi.advanceTimersByTimeAsync(FIRST_LOAD_RETRY_MAX_MS * 2);
      expect(info).toHaveBeenCalledTimes(1);
    } finally {
      engine.getState().stop();
      vi.useRealTimers();
    }
  });

  it('keeps asking a server that did not answer at the first load (audit C5)', async () => {
    vi.useFakeTimers();
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const { engine, transport } = await device(backend, 'dev1');
    try {
      // The server is restarting as the tab opens.
      transport.offline = true;
      await engine.getState().start();
      expect(engine.getState().phase).toBe('standalone');
      await vi.advanceTimersByTimeAsync(FIRST_LOAD_RETRY_MS);
      expect(engine.getState().phase).toBe('standalone');
      // Back: the next look finds it, as a reload would.
      transport.offline = false;
      await vi.advanceTimersByTimeAsync(FIRST_LOAD_RETRY_MS * 2);
      expect(engine.getState().phase).toBe('signed-out');
    } finally {
      engine.getState().stop();
      vi.useRealTimers();
    }
  });

  it('asks for a login, then joins the device to the account', async () => {
    const backend = new FakeBackend();
    const ben = backend.addAccount('ben', 'correct horse battery');
    const { engine, store } = await device(backend, 'dev1');
    addTask(store, 'Mow');
    await engine.getState().start();
    expect(engine.getState().phase).toBe('signed-out');

    expect((await engine.getState().signIn('ben', 'wrong')).kind).toBe('invalid');
    expect((await engine.getState().signIn('ben', 'correct horse battery')).kind).toBe('ok');
    // The device has a task of its own: asked first (audit W5), then it joins.
    expect(engine.getState().phase).toBe('join-question');
    expect(backend.server.rows.size).toBe(0);
    await engine.getState().answerJoin(true);
    expect(engine.getState().phase).toBe('ready');
    expect(engine.getState().status).toBe('idle');
    expect(engine.getState().lastSynced).not.toBeNull();
    // The device's data now belongs to the account, and the server has it.
    expect(store.getState().workspace!.owner).toBe(ben.id);
    const onServer = [...backend.server.rows.values()].map((row) => row.change.entity);
    expect(onServer.some((entity) => (entity as { title?: string }).title === 'Mow')).toBe(true);
  });

  it('holds a file back while the server takes no more uploads today, and sends it later (audit S5)', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    const task = addTask(laptop.store, 'Paint the fence');
    const bytes = new TextEncoder().encode('red');
    const sha256 = sha256Hex(bytes);
    await laptop.engine.getState().blobs.put(sha256, new Blob([bytes], { type: 'text/plain' }));
    laptop.store.getState().apply(
      (ctx, ws) =>
        addAttachment(ctx, ws, {
          taskId: task,
          name: 'colour.txt',
          size: 3,
          mime: 'text/plain',
          sha256,
        }).workspace,
    );

    backend.uploadsWait = true;
    await laptop.engine.getState().syncNow();
    expect(backend.files.has(sha256)).toBe(false);
    expect(laptop.engine.getState().notice?.filesWaiting).toEqual(['colour.txt']);
    // Not "too large": it is not kept back for good, and the attachment is not on the server yet.
    expect(laptop.engine.getState().notice?.filesKept).toBeUndefined();
    const onServer = () =>
      [...backend.server.rows.values()].some((row) => row.change.collection === 'attachments');
    expect(onServer()).toBe(false);

    // The next day: it goes on its own.
    backend.uploadsWait = false;
    await laptop.engine.getState().syncNow();
    expect(backend.files.has(sha256)).toBe(true);
    expect(onServer()).toBe(true);
  });

  it('sends a file before the attachment that names it, and keeps a too-large one on the device', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    backend.maxFileBytes = 5;
    const laptop = await device(backend, 'laptop');
    const phone = await device(backend, 'phone');
    for (const each of [laptop, phone]) {
      await each.engine.getState().start();
      await each.engine.getState().signIn('ben', 'correct horse battery');
    }
    const task = addTask(laptop.store, 'Paint the fence');
    const attach = async (name: string, text: string) => {
      const bytes = new TextEncoder().encode(text);
      const sha256 = sha256Hex(bytes);
      await laptop.engine.getState().blobs.put(sha256, new Blob([bytes], { type: 'text/plain' }));
      laptop.store.getState().apply(
        (ctx, ws) =>
          addAttachment(ctx, ws, {
            taskId: task,
            name,
            size: bytes.length,
            mime: 'text/plain',
            sha256,
          }).workspace,
      );
      return sha256;
    };
    const small = await attach('colour.txt', 'red');
    const big = await attach('swatches.txt', 'far too many bytes');
    await laptop.engine.getState().syncNow();

    expect(backend.files.has(small)).toBe(true);
    expect(backend.files.has(big)).toBe(false);
    expect(laptop.engine.getState().notice?.filesKept).toEqual(['swatches.txt']);

    // The phone learns only of the file it can fetch.
    await phone.engine.getState().syncNow();
    const names = phone.store
      .getState()
      .workspace!.entities.attachments.map((attachment) => attachment.name);
    expect(names).toEqual(['colour.txt']);
    expect(await (await phone.transport.files.download(small))!.text()).toBe('red');
    // Asked again, the laptop does not tell twice.
    laptop.engine.getState().dismissNotice();
    await laptop.engine.getState().syncNow();
    expect(laptop.engine.getState().notice).toBeNull();
  });

  it('two devices converge, including edits made offline', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    const phone = await device(backend, 'phone');
    addTask(laptop.store, 'Mow');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    await laptop.engine.getState().answerJoin(true);
    await phone.engine.getState().start();
    await phone.engine.getState().signIn('ben', 'correct horse battery');
    // The phone joined an account with data: one Mess Drawer, the laptop's task.
    expect(titles(phone.store)).toEqual(['Mow']);
    expect(
      phone.store.getState().workspace!.entities.lists.filter((list) => list.isInbox),
    ).toHaveLength(1);

    // Both go offline and edit.
    laptop.transport.offline = true;
    phone.transport.offline = true;
    const mow = laptop.store.getState().workspace!.entities.tasks[0]!.id;
    laptop.store.getState().apply((ctx, ws) => updateTask(ctx, ws, mow, { title: 'Mow the lawn' }));
    phone.store.getState().apply((ctx, ws) => updateTask(ctx, ws, mow, { priority: 3 }));
    addTask(phone.store, 'Rake');
    await laptop.engine.getState().syncNow();
    expect(laptop.engine.getState().status).toBe('offline');

    // Back online: everything meets in the middle.
    laptop.transport.offline = false;
    phone.transport.offline = false;
    await phone.engine.getState().syncNow();
    await laptop.engine.getState().syncNow();
    await phone.engine.getState().syncNow();
    expect(titles(laptop.store)).toEqual(['Mow the lawn', 'Rake']);
    expect(titles(phone.store)).toEqual(['Mow the lawn', 'Rake']);
    const onPhone = phone.store
      .getState()
      .workspace!.entities.tasks.find((task) => task.id === mow)!;
    expect(onPhone.priority).toBe(3);
    expect(
      laptop.store.getState().workspace!.entities.tasks.find((task) => task.id === mow),
    ).toEqual(onPhone);
  });

  // The server's copy of a task acknowledged everything this device had on it, also an edit made
  // while the request was on its way and not in it: when another device's later change to the
  // same task came back in that answer, the edit here was never sent, and stayed on this device
  // alone (2026-12-24 review).
  it('still sends an edit made during a sync whose answer brings a later change to the same task', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    const phone = await device(backend, 'phone');
    const mow = addTask(laptop.store, 'Mow');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    await laptop.engine.getState().answerJoin(true);
    await phone.engine.getState().start();
    await phone.engine.getState().signIn('ben', 'correct horse battery');
    expect(titles(phone.store)).toEqual(['Mow']);

    // While the phone's request is on its way: a new title on the phone, then a priority on the
    // laptop, which the server has before it answers the phone.
    const sync = phone.transport.sync.bind(phone.transport);
    let once = true;
    phone.transport.sync = async (request) => {
      if (once) {
        once = false;
        phone.store
          .getState()
          .apply((ctx, ws) => updateTask(ctx, ws, mow, { title: 'Mow the lawn' }));
        laptop.store.getState().apply((ctx, ws) => updateTask(ctx, ws, mow, { priority: 3 }));
        await laptop.engine.getState().syncNow();
      }
      return sync(request);
    };
    await phone.engine.getState().syncNow();
    await phone.engine.getState().syncNow();
    await laptop.engine.getState().syncNow();

    const onLaptop = laptop.store
      .getState()
      .workspace!.entities.tasks.find((task) => task.id === mow)!;
    expect(onLaptop.title).toBe('Mow the lawn');
    expect(onLaptop.priority).toBe(3);
    expect(
      phone.store.getState().workspace!.entities.tasks.find((task) => task.id === mow),
    ).toEqual(onLaptop);
  });

  it('takes many pages of changes in together, not page by page (R-FB-94)', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    const phone = await device(backend, 'phone');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    await phone.engine.getState().start();
    await phone.engine.getState().signIn('ben', 'correct horse battery');

    // The phone was away while the laptop added a lot.
    for (let index = 0; index < 30; index += 1) addTask(laptop.store, `Task ${index}`);
    await laptop.engine.getState().syncNow();
    backend.server.pageSize = 5;
    let pages = 0;
    const sync = phone.transport.sync.bind(phone.transport);
    phone.transport.sync = (request) => {
      pages += 1;
      return sync(request);
    };
    let updates = 0;
    const stop = phone.store.subscribe((state, previous) => {
      if (state.workspace !== previous.workspace) updates += 1;
    });
    await phone.engine.getState().syncNow();
    stop();
    expect(titles(phone.store)).toHaveLength(30);
    expect(pages).toBeGreaterThanOrEqual(6);
    // The first page at once, the rest together.
    expect(updates).toBeLessThanOrEqual(3);
    // Where the sync stands is kept only with the data it stands for: the next sync asks for nothing old.
    pages = 0;
    await phone.engine.getState().syncNow();
    expect(pages).toBe(1);
  });

  it('stores where the sync stands only once the data it stands for is stored (2026-11-20)', async () => {
    const backend = new FakeBackend();
    const ben = backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    for (let index = 0; index < 12; index += 1) addTask(laptop.store, `Task ${index}`);
    await laptop.engine.getState().syncNow();
    backend.server.pageSize = 5;

    // A phone whose workspace saves itself well after the sync: what storage holds each time the
    // cursor is stored is what a page closed at that moment would come back to.
    const phone = await device(backend, 'phone', { saveDelayMs: 60_000 });
    const seen: { cursor: number; owner: string | undefined; tasks: Set<string> }[] = [];
    const saveMeta = phone.storage.saveMeta.bind(phone.storage);
    phone.storage.saveMeta = async (key, value) => {
      const cursor = (value as { cursor?: number }).cursor ?? 0;
      if (key === 'sync' && cursor > 0) {
        const stored = (await phone.storage.load()) as WorkspaceFile | null;
        seen.push({
          cursor,
          owner: stored?.owner,
          tasks: new Set(stored?.entities.tasks.map((task) => task.id) ?? []),
        });
      }
      return saveMeta(key, value);
    };
    await phone.engine.getState().start();
    await phone.engine.getState().signIn('ben', 'correct horse battery');

    expect(seen.length).toBeGreaterThan(0);
    const rows = [...backend.server.rows.values()];
    for (const { cursor, owner, tasks } of seen) {
      expect(owner).toBe(ben.id);
      const covered = rows.filter((row) => row.seq <= cursor && row.change.collection === 'tasks');
      expect(covered.filter((row) => !tasks.has(row.change.entity.id))).toEqual([]);
    }
  });

  it('asks nothing about tasks that already belong to the account, after a reload mid-link', async () => {
    const backend = new FakeBackend();
    const ben = backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    addTask(laptop.store, 'Mow');
    await laptop.engine.getState().syncNow();

    const phone = await device(backend, 'phone');
    await phone.engine.getState().start();
    await phone.engine.getState().signIn('ben', 'correct horse battery');
    expect(titles(phone.store)).toEqual(['Mow']);
    // The page went after the joined workspace was stored and before where the sync stands was
    // (QA, 2026-11-20): storage holds the account's own tasks, and no link.
    phone.engine.getState().stop();
    await phone.storage.saveMeta('sync', null);
    const rows = backend.server.rows.size;

    const again = await device(backend, 'phone', { storage: phone.storage });
    expect(again.store.getState().workspace!.owner).toBe(ben.id);
    await again.engine.getState().start();
    await again.engine.getState().signIn('ben', 'correct horse battery');
    expect(again.engine.getState().phase).toBe('ready');
    expect(again.engine.getState().join).toBeNull();
    expect(titles(again.store)).toEqual(['Mow']);
    // The link is finished, and nothing the server has already was sent again.
    expect(((await again.storage.loadMeta('sync')) as { account: string }).account).toBe(ben.id);
    expect(backend.server.rows.size).toBe(rows);
  });

  it('sends the device own tasks once and asks nothing more, after a reload mid "add them" (Dev 2)', async () => {
    const backend = new FakeBackend();
    const ben = backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    addTask(laptop.store, 'Mow');
    await laptop.engine.getState().syncNow();

    const phone = await device(backend, 'phone');
    addTask(phone.store, 'Call the vet');
    await phone.engine.getState().start();
    await phone.engine.getState().signIn('ben', 'correct horse battery');
    expect(phone.engine.getState().phase).toBe('join-question');
    // The page goes after the joined workspace is stored and before where the sync stands is.
    const keep = phone.storage.saveMeta.bind(phone.storage);
    const save = vi
      .spyOn(phone.storage, 'saveMeta')
      .mockImplementation((key, value) =>
        key === 'sync' && (value as { account?: string } | null)?.account === ben.id
          ? Promise.reject(new Error('the page went'))
          : keep(key, value),
      );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await phone.engine.getState().answerJoin(true);
    } finally {
      error.mockRestore();
      save.mockRestore();
    }
    phone.engine.getState().stop();
    expect(await phone.storage.loadMeta('sync')).toBeNull();
    const sent = (title: string) =>
      [...backend.server.rows.values()].filter(
        (row) => (row.change.entity as { title?: string }).title === title,
      ).length;
    expect(sent('Call the vet')).toBe(0);

    const again = await device(backend, 'phone', { storage: phone.storage });
    expect(again.store.getState().workspace!.owner).toBe(ben.id);
    await again.engine.getState().start();
    await again.engine.getState().signIn('ben', 'correct horse battery');
    expect(again.engine.getState().phase).toBe('ready');
    expect(again.engine.getState().join).toBeNull();
    expect(titles(again.store)).toEqual(['Call the vet', 'Mow']);
    expect(sent('Call the vet')).toBe(1);
    await laptop.engine.getState().syncNow();
    expect(titles(laptop.store)).toEqual(['Call the vet', 'Mow']);
  });

  it('links again a device whose sync state was stored without its data', async () => {
    const backend = new FakeBackend();
    const ben = backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    addTask(laptop.store, 'Mow');
    await laptop.engine.getState().syncNow();

    // As Dev 2's emulator was left: the cursor stored for the account, the workspace still the
    // fresh device's own (its starter inbox, profile and settings, owned by nobody's account).
    const phone = await device(backend, 'phone');
    const latest = Math.max(...[...backend.server.rows.values()].map((row) => row.seq));
    await phone.storage.saveMeta('sync', {
      account: ben.id,
      cursor: latest,
      acks: {},
      epoch: null,
    });
    // A task made on the phone while it was stuck, never synced: the relink must not lose it.
    addTask(phone.store, 'Call the vet');
    await phone.store.getState().flush();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await phone.engine.getState().start();
      await phone.engine.getState().signIn('ben', 'correct horse battery');
      expect(warn).toHaveBeenCalledWith(
        'PeckList: sync state stored without its data; linking this device again',
        { cursor: latest },
      );
    } finally {
      warn.mockRestore();
    }
    expect(phone.engine.getState().phase).toBe('ready');
    expect(phone.store.getState().workspace!.owner).toBe(ben.id);
    expect(titles(phone.store)).toEqual(['Call the vet', 'Mow']);
    // Nothing of the starter workspace was sent and refused, and the phone's own task reached the server.
    expect(phone.engine.getState().notice?.refused ?? 0).toBe(0);
    await laptop.engine.getState().syncNow();
    expect(titles(laptop.store)).toEqual(['Call the vet', 'Mow']);
  });

  it('pushes a big restore with each task and its comments in the same push (audit B5)', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    const ids: string[] = [];
    laptop.store.getState().apply((ctx, ws) => {
      let next = ws;
      for (let index = 0; index < 1001; index += 1) {
        const made = createTask(ctx, next, { title: `Task ${index}`, listId: inboxOf(next) });
        ids.push(made.task.id);
        next = addComment(ctx, made.workspace, made.task.id, `Note ${index}`).workspace;
      }
      return next;
    });
    await laptop.engine.getState().syncNow();
    laptop.store
      .getState()
      .apply((ctx, ws) => ids.reduce((next, id) => deleteTask(ctx, next, id), ws));
    await laptop.engine.getState().syncNow();

    const pushes: SyncChange[][] = [];
    const sync = laptop.transport.sync.bind(laptop.transport);
    laptop.transport.sync = (request) => {
      if (request.changes.length > 0) pushes.push(request.changes);
      return sync(request);
    };
    laptop.store
      .getState()
      .apply((ctx, ws) => ids.reduce((next, id) => restoreTask(ctx, next, id), ws));
    await laptop.engine.getState().syncNow();
    // More than one push (over 1000 changes), and never a comment apart from its task.
    expect(pushes.length).toBeGreaterThan(1);
    expect(pushes.flat()).toHaveLength(2002);
    for (const push of pushes) {
      const tasks = new Set(
        push.filter((each) => each.collection === 'tasks').map((each) => each.entity.id),
      );
      for (const each of push.filter((change) => change.collection === 'comments')) {
        expect(tasks.has((each.entity as unknown as { taskId: string }).taskId)).toBe(true);
      }
    }
  });

  it('opens live updates again after a sync once the stream ended for good', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    expect(backend.listeners.size).toBe(1);
    // The stream cap's 429, or a proxy's 502 during a deploy.
    backend.endStreams();
    expect(backend.listeners.size).toBe(0);
    await laptop.engine.getState().syncNow();
    expect(backend.listeners.size).toBe(1);
    // A sync while it is open opens no second one.
    await laptop.engine.getState().syncNow();
    expect(backend.listeners.size).toBe(1);
  });

  it('starts over when a sync has hung, instead of queueing behind it forever', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    // The phone's engine keeps its own clock, so the hang can be aged without waiting.
    const storage = createMemoryStorage();
    const store = createWorkspaceStore({
      storage,
      validator: createAjvValidator(),
      ids: createUlidGenerator(),
      node: 'phone',
      now: () => (clock += 1000),
      saveDelayMs: 0,
    });
    await store.getState().init();
    const transport = backend.device();
    transport.device = 'phone';
    let phoneClock = clock;
    const engine = createSyncEngine({
      transport,
      device: 'phone',
      workspace: store,
      storage,
      debounceMs: 60_000,
      intervalMs: 600_000,
      now: () => phoneClock,
    });
    engines.push(engine);
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');

    // The next request never answers (the page was paused while it was out).
    const real = transport.sync.bind(transport);
    let hung = false;
    transport.sync = (request) => {
      if (hung) return real(request);
      hung = true;
      return new Promise(() => undefined);
    };
    void engine.getState().syncNow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hung).toBe(true);
    addTask(store, 'Water the plants');
    // Soon after, a sync only queues behind the hung one.
    phoneClock += 10_000;
    const queued = engine.getState().syncNow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await laptop.engine.getState().syncNow();
    expect(titles(laptop.store)).toEqual([]);
    // Once it has hung long enough, a sync starts afresh and the change goes through.
    phoneClock += STALE_SYNC_MS;
    await engine.getState().syncNow();
    await laptop.engine.getState().syncNow();
    expect(titles(laptop.store)).toEqual(['Water the plants']);
    expect(engine.getState().status).toBe('idle');
    void queued;
  });

  it("another device's change arrives at once, not on the next timer", async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    const phone = await device(backend, 'phone');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    await phone.engine.getState().start();
    await phone.engine.getState().signIn('ben', 'correct horse battery');
    // The phone's sign-in pushed its profile, which the laptop hears about and pulls: let it settle.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const before = backend.server.calls;

    addTask(laptop.store, 'Rake');
    await laptop.engine.getState().syncNow();
    await waitFor(() => expect(titles(phone.store)).toEqual(['Rake']));
    // The laptop skipped its own event: one sync for the push, one for the phone's pull.
    expect(backend.server.calls - before).toBe(2);
  });

  it('takes the server copy back when a change is refused', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const { engine, store } = await device(backend, 'dev1');
    const id = addTask(store, 'Mow');
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    await engine.getState().answerJoin(true);

    backend.server.refuse.add(id);
    store.getState().apply((ctx, ws) => updateTask(ctx, ws, id, { title: 'Not allowed' }));
    await engine.getState().syncNow();
    expect(titles(store)).toEqual(['Mow']);
    // It stays put: nothing is pushed again.
    const calls = backend.server.calls;
    await engine.getState().syncNow();
    expect(backend.server.calls).toBe(calls + 1);
    expect(titles(store)).toEqual(['Mow']);

    // A refused new entity the user may not see leaves the device.
    const other = addTask(store, 'Sneaky');
    backend.server.refuse.add(other);
    await engine.getState().syncNow();
    expect(titles(store)).toEqual(['Mow']);
  });

  // Audit C1: one change the server could not take used to fail every sync after it.
  it('keeps a change the server sets aside and syncs everything after it', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const { engine, store } = await device(backend, 'dev1');
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');

    const odd = addTask(store, 'Odd one');
    backend.invalid.set(odd, 'invalid_change');
    await engine.getState().syncNow();
    expect(engine.getState().status).toBe('idle');
    expect(engine.getState().notice).toMatchObject({ setAside: 1 });
    // It stays on this device.
    expect(titles(store)).toEqual(['Odd one']);

    const next = addTask(store, 'Rake');
    await engine.getState().syncNow();
    expect(engine.getState().status).toBe('idle');
    const onServer = [...backend.server.rows.keys()];
    expect(onServer).toContain(next);
    expect(onServer).not.toContain(odd);
    // Not sent again, so not set aside again.
    expect(engine.getState().notice).toMatchObject({ setAside: 1 });
  });

  it("says once when this device's clock is well off the server's", async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const { engine, store } = await device(backend, 'dev1');
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    expect(engine.getState().notice).toBeNull();

    // A server ten minutes behind: this device is ahead.
    backend.serverTime = Date.now() - 10 * 60_000;
    addTask(store, 'Mow');
    await engine.getState().syncNow();
    expect(engine.getState().notice).toMatchObject({ clock: 'ahead' });

    engine.getState().dismissNotice();
    addTask(store, 'Rake');
    await engine.getState().syncNow();
    expect(engine.getState().notice).toBeNull();
  });

  it('takes a server within a few minutes of this device as on time', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    backend.serverTime = Date.now() + 2 * 60_000;
    const { engine, store } = await device(backend, 'dev1');
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    addTask(store, 'Mow');
    await engine.getState().syncNow();
    expect(engine.getState().notice).toBeNull();
  });

  it('viewing as someone shows only what their account has and never writes to it (audit C4)', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    addTask(laptop.store, 'Mow');
    await laptop.engine.getState().syncNow();
    const rows = backend.server.rows.size;

    const viewing = await device(backend, 'viewas', { readOnly: true });
    await viewing.engine.getState().start();
    await viewing.engine.getState().signIn('ben', 'correct horse battery');
    const seen = viewing.store.getState().workspace!;
    expect(titles(viewing.store)).toEqual(['Mow']);
    // Ben's own Mess Drawer, not a second one this tab made up.
    expect(seen.entities.lists.map((list) => list.id)).toEqual(
      laptop.store.getState().workspace!.entities.lists.map((list) => list.id),
    );
    expect(backend.server.rows.size).toBe(rows);

    addTask(viewing.store, 'Admin was here');
    await viewing.engine.getState().syncNow();
    expect(backend.server.rows.size).toBe(rows);
    await laptop.engine.getState().syncNow();
    expect(titles(laptop.store)).toEqual(['Mow']);
  });

  it("tells the server the device's zone, and again only when it moves", async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    let zone = 'America/Chicago';
    const phone = await device(backend, 'phone', { deviceZone: () => zone });
    const sent = vi.spyOn(phone.transport, 'sync');
    const zones = () => sent.mock.calls.map(([request]) => request.zone).filter(Boolean);
    await phone.engine.getState().start();
    await phone.engine.getState().signIn('ben', 'correct horse battery');
    await phone.engine.getState().syncNow();
    expect(zones()).toEqual(['America/Chicago']);

    // Unchanged: nothing more, however often it syncs. A laptop left at home stays quiet this way.
    addTask(phone.store, 'Pack');
    await phone.engine.getState().syncNow();
    expect(zones()).toEqual(['America/Chicago']);

    zone = 'Asia/Tokyo';
    await phone.engine.getState().syncNow();
    await phone.engine.getState().syncNow();
    expect(zones()).toEqual(['America/Chicago', 'Asia/Tokyo']);

    // An admin viewing as Ben says nothing about where Ben is.
    const viewing = await device(backend, 'viewas', {
      readOnly: true,
      deviceZone: () => 'Europe/Paris',
    });
    const viewed = vi.spyOn(viewing.transport, 'sync');
    await viewing.engine.getState().start();
    await viewing.engine.getState().signIn('ben', 'correct horse battery');
    await viewing.engine.getState().syncNow();
    expect(viewed.mock.calls.some(([request]) => request.zone)).toBe(false);
  });

  it("a first sign-in leaves a device's own tasks out when told to (audit W5)", async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    addTask(laptop.store, 'Ben on the laptop');
    await laptop.engine.getState().syncNow();

    // A shared computer with a stranger's standalone tasks on it.
    const shared = await device(backend, 'shared');
    addTask(shared.store, "A stranger's diary");
    await shared.engine.getState().start();
    await shared.engine.getState().signIn('ben', 'correct horse battery');
    expect(shared.engine.getState().phase).toBe('join-question');
    await shared.engine.getState().answerJoin(false);
    expect(shared.engine.getState().phase).toBe('ready');
    expect(titles(shared.store)).toEqual(['Ben on the laptop']);
    await laptop.engine.getState().syncNow();
    expect(titles(laptop.store)).toEqual(['Ben on the laptop']);
  });

  it('adds the tasks a phone made without a server, after asking (PL-070)', async () => {
    const backend = new FakeBackend();
    const ben = backend.addAccount('ben', 'correct horse battery');
    // The Android app's "this device only" data, handed over on connecting.
    const standalone = await device(backend, 'standalone');
    addTask(standalone.store, 'Pick up the garlic');
    let handed: string | null = serializeWorkspace(standalone.store.getState().workspace!);
    const phoneTasks = {
      peek: () => Promise.resolve(handed),
      clear: () => {
        handed = null;
        return Promise.resolve();
      },
      label: 'Add tasks from this phone',
    };
    const { engine, store } = await device(backend, 'phone', { phoneTasks });
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    expect(engine.getState().phase).toBe('join-question');
    expect(engine.getState().join).toBe('phone');
    expect(await engine.getState().answerJoin(true)).toBe('ok');
    expect(engine.getState().phase).toBe('ready');
    expect(engine.getState().join).toBeNull();
    expect(handed).toBeNull();
    expect(titles(store)).toEqual(['Pick up the garlic']);
    expect(store.getState().workspace!.owner).toBe(ben.id);
    const onServer = [...backend.server.rows.values()].map((row) => row.change.entity);
    expect(
      onServer.some((entity) => (entity as { title?: string }).title === 'Pick up the garlic'),
    ).toBe(true);
    // Asked once: the next start goes straight in.
    await engine.getState().start();
    expect(engine.getState().phase).toBe('ready');
  });

  it("leaves a phone's tasks on the phone when told to, adding nothing (PL-070)", async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const standalone = await device(backend, 'standalone');
    addTask(standalone.store, 'A private note to self');
    let handed: string | null = serializeWorkspace(standalone.store.getState().workspace!);
    const phoneTasks = {
      peek: () => Promise.resolve(handed),
      clear: () => {
        handed = null;
        return Promise.resolve();
      },
      label: 'Add tasks from this phone',
    };
    const { engine, store } = await device(backend, 'phone', { phoneTasks });
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    expect(engine.getState().join).toBe('phone');
    expect(await engine.getState().answerJoin(false)).toBe('ok');
    expect(engine.getState().phase).toBe('ready');
    expect(handed).toBeNull();
    expect(titles(store)).toEqual([]);
    // The phone's own copy is untouched.
    expect(titles(standalone.store)).toEqual(['A private note to self']);
  });

  it('a first sign-in on a device with nothing of its own asks nothing', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const { engine } = await device(backend, 'dev1');
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    expect(engine.getState().phase).toBe('ready');
  });

  it('pushes only what changed', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const { engine, store } = await device(backend, 'dev1');
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    const rows = backend.server.rows.size;
    const seqBefore = Math.max(...[...backend.server.rows.values()].map((row) => row.seq));
    await engine.getState().syncNow();
    expect(Math.max(...[...backend.server.rows.values()].map((row) => row.seq))).toBe(seqBefore);
    addTask(store, 'Rake');
    await engine.getState().syncNow();
    expect(backend.server.rows.size).toBe(rows + 1);
  });

  it('another account on the same device starts from that account, not the old data', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const sam = backend.addAccount('sam', 'sams own password');
    const { engine, store } = await device(backend, 'dev1');
    addTask(store, 'Ben stuff');
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    await engine.getState().answerJoin(true);
    await engine.getState().signOut();
    expect(engine.getState().phase).toBe('signed-out');

    await engine.getState().signIn('sam', 'sams own password');
    expect(store.getState().workspace!.owner).toBe(sam.id);
    expect(titles(store)).toEqual([]);
    // Ben's data never reached Sam's account.
    const samRows = [...backend.server.rows.values()].filter((row) => row.owner === sam.id);
    expect(
      samRows.some((row) => (row.change.entity as { title?: string }).title === 'Ben stuff'),
    ).toBe(false);
  });

  it('after the server is restored from a backup, devices start over from what it has', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const { engine, store } = await device(backend, 'dev1');
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    addTask(store, 'Kept');
    await engine.getState().syncNow();
    // The backup is taken here.
    const backup = new Map(backend.server.rows);
    addTask(store, 'After the backup');
    await engine.getState().syncNow();
    expect(titles(store)).toEqual(['After the backup', 'Kept']);

    // The admin restores it: the server forgets the later task and its data gets a new epoch.
    backend.server.rows.clear();
    for (const [id, row] of backup) backend.server.rows.set(id, row);
    backend.epoch = 'epoch-2';
    // Meanwhile this device changed something of the data before the restore.
    addTask(store, 'Typed before it noticed');
    await engine.getState().syncNow();
    expect(titles(store)).toEqual(['Kept']);
    // None of it was written over the restored data (audit C6).
    const onServer = () =>
      [...backend.server.rows.values()].map(
        (row) => (row.change.entity as { title?: string }).title,
      );
    expect(onServer()).not.toContain('Typed before it noticed');
    // And carries on normally.
    addTask(store, 'New');
    await engine.getState().syncNow();
    expect(onServer()).toContain('New');
  });

  it('a password that must change comes first', async () => {
    const backend = new FakeBackend();
    backend.addAccount('admin', 'generated password', { mustChangePassword: true, role: 'admin' });
    const { engine } = await device(backend, 'dev1');
    await engine.getState().start();
    await engine.getState().signIn('admin', 'generated password');
    expect(engine.getState().phase).toBe('password-change');
    expect((await engine.getState().changePassword('generated password', 'short')).kind).toBe(
      'too-short',
    );
    await engine.getState().changePassword('generated password', 'a brand new password');
    expect(engine.getState().phase).toBe('ready');
  });

  it('finds its account again when a synced device opened while the server was down (audit C5)', async () => {
    vi.useFakeTimers();
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const { engine, transport, store, storage } = await device(backend, 'dev1');
    let again: SyncEngine | null = null;
    try {
      await engine.getState().start();
      await engine.getState().signIn('ben', 'correct horse battery');
      engine.getState().stop();

      // The tab opens with the server restarting: it works offline, with no account to show yet.
      transport.offline = true;
      again = createSyncEngine({
        transport,
        device: 'dev1',
        workspace: store,
        storage,
        debounceMs: 60_000,
        intervalMs: 600_000,
      });
      await again.getState().start();
      expect(again.getState().phase).toBe('ready');
      expect(again.getState().account).toBeNull();

      // Back: the next look brings the account back, as only a reload used to.
      transport.offline = false;
      await vi.advanceTimersByTimeAsync(FIRST_LOAD_RETRY_MS);
      expect(again.getState().account?.username).toBe('ben');
      expect(again.getState().status).toBe('idle');
    } finally {
      again?.getState().stop();
      engine.getState().stop();
      vi.useRealTimers();
    }
  });

  it('keeps working offline after an earlier sync', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const first = await device(backend, 'dev1');
    await first.engine.getState().start();
    await first.engine.getState().signIn('ben', 'correct horse battery');

    // The same device later starts with no connection: it knows it is linked.
    const again = createSyncEngine({
      transport: first.transport,
      workspace: first.store,
      storage: first.storage,
      debounceMs: 60_000,
      intervalMs: 600_000,
    });
    engines.push(again);
    first.transport.offline = true;
    await again.getState().start();
    expect(again.getState().phase).toBe('ready');
    expect(again.getState().status).toBe('offline');
  });

  it('signing out leaves nothing readable, not even offline (audit W1)', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const first = await device(backend, 'dev1');
    await first.engine.getState().start();
    await first.engine.getState().signIn('ben', 'correct horse battery');
    addTask(first.store, 'Diary');
    await first.engine.getState().blobs.put('a'.repeat(64), new Blob(['photo']));
    await first.engine.getState().syncNow();

    expect((await first.engine.getState().signOut()).kind).toBe('signed-out');
    expect(first.engine.getState().phase).toBe('signed-out');
    expect(titles(first.store)).toEqual([]);
    expect(JSON.stringify(await first.storage.load())).not.toContain('Diary');
    expect(await first.storage.loadMeta('sync')).toBeNull();
    expect(await first.engine.getState().blobs.has('a'.repeat(64))).toBe(false);

    // Started again with no connection: no account to fall back on, so no way in to Ben's data.
    const again = createSyncEngine({
      transport: first.transport,
      workspace: first.store,
      storage: first.storage,
      debounceMs: 60_000,
      intervalMs: 600_000,
    });
    engines.push(again);
    first.transport.offline = true;
    await again.getState().start();
    expect(again.getState().phase).not.toBe('ready');
    expect(titles(first.store)).toEqual([]);
  });

  it('a signed-out server reloaded offline shows the sign-in page, then asks again (QA, 2026-12-04)', async () => {
    vi.useFakeTimers();
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const first = await device(backend, 'dev1');
    try {
      await first.engine.getState().start();
      await first.engine.getState().signIn('ben', 'correct horse battery');
      expect((await first.engine.getState().signOut()).kind).toBe('signed-out');
      first.engine.getState().stop();

      // Reloaded with no connection: the sign-in page for when it's back, never an empty Today.
      first.transport.offline = true;
      const again = createSyncEngine({
        transport: first.transport,
        workspace: first.store,
        storage: first.storage,
        debounceMs: 60_000,
        intervalMs: 600_000,
      });
      engines.push(again);
      await again.getState().start();
      expect(again.getState().phase).toBe('signed-out');
      expect(again.getState().status).toBe('offline');
      expect(titles(first.store)).toEqual([]);

      // Back: the next look asks the server, which still says signed out.
      first.transport.offline = false;
      await vi.advanceTimersByTimeAsync(FIRST_LOAD_RETRY_MS);
      expect(again.getState().phase).toBe('signed-out');
      expect(again.getState().status).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a copy on a static host still opens standalone with no connection', async () => {
    const backend = new FakeBackend();
    const first = await device(backend, 'dev1');
    // No PeckList server at this address.
    first.transport.info = () => Promise.resolve(null);
    await first.engine.getState().start();
    expect(first.engine.getState().phase).toBe('standalone');
    first.engine.getState().stop();

    const again = createSyncEngine({
      transport: first.transport,
      workspace: first.store,
      storage: first.storage,
      debounceMs: 60_000,
      intervalMs: 600_000,
    });
    engines.push(again);
    first.transport.info = () => Promise.reject(new SyncFailure('offline', 'no connection'));
    await again.getState().start();
    expect(again.getState().phase).toBe('standalone');
  });

  it('asks before signing out would lose changes the server has not taken', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const { engine, store, transport } = await device(backend, 'dev1');
    await engine.getState().start();
    await engine.getState().signIn('ben', 'correct horse battery');
    transport.offline = true;
    addTask(store, 'Written on the train');

    expect(await engine.getState().signOut()).toEqual({ kind: 'unsynced', count: 1 });
    expect(engine.getState().phase).toBe('ready');
    expect(titles(store)).toEqual(['Written on the train']);

    expect((await engine.getState().signOut({ discard: true })).kind).toBe('signed-out');
    expect(titles(store)).toEqual([]);

    // The server never heard of that sign-out: the next start that reaches it ends the session
    // first, instead of signing straight back in.
    transport.offline = false;
    expect(await transport.me()).not.toBeNull();
    await engine.getState().start();
    expect(engine.getState().phase).toBe('signed-out');
    expect(await transport.me()).toBeNull();
  });

  it('says when the app or the server needs an update', async () => {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    backend.schemaVersion += 1;
    const { engine } = await device(backend, 'dev1');
    await engine.getState().start();
    expect(engine.getState().status).toBe('app-update');

    const older = new FakeBackend();
    older.schemaVersion -= 1;
    const second = await device(older, 'dev2');
    await second.engine.getState().start();
    expect(second.engine.getState().status).toBe('server-behind');
  });
});

describe('the one full pull again (needsRepull)', () => {
  type Device = Awaited<ReturnType<typeof device>>;

  /** The phone as an older version left it: no repull mark, and `workspace` as what it kept. */
  async function asOlderVersionLeftIt(phone: Device, workspace: WorkspaceFile) {
    await phone.store.getState().reset(workspace);
    const meta = (await phone.storage.loadMeta('sync')) as Record<string, unknown>;
    delete meta.repull;
    await phone.storage.saveMeta('sync', meta);
  }

  /** The cursor of each sync request this device sends from now on. */
  function cursorsSent(phone: Device): (number | null)[] {
    const sent: (number | null)[] = [];
    const sync = phone.transport.sync.bind(phone.transport);
    phone.transport.sync = (request) => {
      sent.push(request.cursor);
      return sync(request);
    };
    return sent;
  }

  const repullOf = async (phone: Device) =>
    ((await phone.storage.loadMeta('sync')) as { repull?: string | null }).repull;

  async function laptopAndPhone() {
    const backend = new FakeBackend();
    backend.addAccount('ben', 'correct horse battery');
    const laptop = await device(backend, 'laptop');
    await laptop.engine.getState().start();
    await laptop.engine.getState().signIn('ben', 'correct horse battery');
    addTask(laptop.store, 'Mow');
    await laptop.engine.getState().syncNow();
    const phone = await device(backend, 'phone');
    await phone.engine.getState().start();
    await phone.engine.getState().signIn('ben', 'correct horse battery');
    return { backend, laptop, phone };
  }

  it('a device linked now never pulls everything again', async () => {
    const { laptop, phone } = await laptopAndPhone();
    expect(await repullOf(phone)).toBe('done');
    const sent = cursorsSent(phone);
    addTask(laptop.store, 'Rake');
    await laptop.engine.getState().syncNow();
    await phone.engine.getState().syncNow();
    await phone.engine.getState().syncNow();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent).not.toContain(0);
    expect(titles(phone.store)).toEqual(['Mow', 'Rake']);
  });

  it('brings back what an older version lost after a regular pull (2026-11-20)', async () => {
    const { laptop, phone } = await laptopAndPhone();
    const kept = phone.store.getState().workspace!;
    addTask(laptop.store, 'Late');
    await laptop.engine.getState().syncNow();
    await phone.engine.getState().syncNow();
    expect(titles(phone.store)).toEqual(['Late', 'Mow']);
    // The page with "Late" was taken in, the cursor stored, and the app closed before the data
    // was: the cursor is past it, the device does not have it.
    await asOlderVersionLeftIt(phone, kept);
    expect(titles(phone.store)).toEqual(['Mow']);

    const sent = cursorsSent(phone);
    await phone.engine.getState().syncNow();
    expect(sent[0]).toBe(0);
    expect(titles(phone.store)).toEqual(['Late', 'Mow']);
    expect(await repullOf(phone)).toBe('done');
    // Once only.
    await phone.engine.getState().syncNow();
    expect(sent.filter((cursor) => cursor === 0)).toHaveLength(1);
  });

  it('keeps and sends what the device changed but had not sent yet', async () => {
    const { backend, laptop, phone } = await laptopAndPhone();
    const kept = phone.store.getState().workspace!;
    addTask(laptop.store, 'Late');
    await laptop.engine.getState().syncNow();
    await phone.engine.getState().syncNow();
    await asOlderVersionLeftIt(phone, kept);
    // Changed here, not sent yet: a new task, and a title edit to one the server has.
    addTask(phone.store, 'Mine');
    const mow = phone.store
      .getState()
      .workspace!.entities.tasks.find((task) => task.title === 'Mow')!;
    phone.store
      .getState()
      .apply((ctx, ws) => updateTask(ctx, ws, mow.id, { title: 'Mow the lawn' }));

    await phone.engine.getState().syncNow();
    expect(titles(phone.store)).toEqual(['Late', 'Mine', 'Mow the lawn']);
    const onServer = [...backend.server.rows.values()]
      .filter((row) => row.change.collection === 'tasks')
      .map((row) => (row.change.entity as unknown as { title: string }).title);
    expect(onServer).toEqual(expect.arrayContaining(['Mine', 'Mow the lawn', 'Late']));
    expect(onServer).not.toContain('Mow');
  });

  it('keeps what the server deleted deleted', async () => {
    const { laptop, phone } = await laptopAndPhone();
    const gone = addTask(laptop.store, 'Gone');
    await laptop.engine.getState().syncNow();
    await phone.engine.getState().syncNow();
    const kept = phone.store.getState().workspace!;
    expect(titles(phone.store)).toEqual(['Gone', 'Mow']);
    // Deleted on the laptop; the phone took the deletion in and lost it again. A second task
    // made and deleted there, which the phone never had at all.
    const never = addTask(laptop.store, 'Never');
    laptop.store.getState().apply((ctx, ws) => deleteTask(ctx, deleteTask(ctx, ws, gone), never));
    await laptop.engine.getState().syncNow();
    await phone.engine.getState().syncNow();
    expect(titles(phone.store)).toEqual(['Mow']);
    await asOlderVersionLeftIt(phone, kept);
    expect(titles(phone.store)).toEqual(['Gone', 'Mow']);

    await phone.engine.getState().syncNow();
    expect(titles(phone.store)).toEqual(['Mow']);
    const tasks = phone.store.getState().workspace!.entities.tasks;
    expect(tasks.find((task) => task.id === gone)?.deletedAt).not.toBeNull();
    expect(tasks.find((task) => task.id === never)?.deletedAt ?? 'absent').not.toBeNull();
  });

  it('carries on from where a pull stopped partway, not from the start', async () => {
    const { backend, laptop, phone } = await laptopAndPhone();
    const kept = phone.store.getState().workspace!;
    for (let index = 0; index < 12; index += 1) addTask(laptop.store, `Box ${index}`);
    await laptop.engine.getState().syncNow();
    await phone.engine.getState().syncNow();
    await asOlderVersionLeftIt(phone, kept);
    backend.server.pageSize = 5;

    // The connection goes after the first page of the pull again.
    const sent = cursorsSent(phone);
    const sync = phone.transport.sync.bind(phone.transport);
    let calls = 0;
    phone.transport.sync = (request) => {
      calls += 1;
      if (calls === 2) phone.transport.offline = true;
      return sync(request);
    };
    await phone.engine.getState().syncNow();
    const stopped = (await phone.storage.loadMeta('sync')) as { cursor: number; repull: string };
    expect(sent[0]).toBe(0);
    expect(stopped.repull).toBe('pending');
    expect(stopped.cursor).toBeGreaterThan(0);

    phone.transport.offline = false;
    sent.length = 0;
    await phone.engine.getState().syncNow();
    expect(sent[0]).toBe(stopped.cursor);
    expect(sent).not.toContain(0);
    expect(titles(phone.store)).toHaveLength(13);
    expect(await repullOf(phone)).toBe('done');
  });
});
