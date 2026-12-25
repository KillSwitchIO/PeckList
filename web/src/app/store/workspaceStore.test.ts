import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAjvValidator } from '../../adapters/ajv-validator.ts';
import { createMemoryStorage } from '../../adapters/memory-storage.ts';
import { createUlidGenerator } from '../../adapters/ulid-ids.ts';
import { getEntity } from '../../core/collections.ts';
import { inboxList } from '../../core/lists.ts';
import { CURRENT_SCHEMA_VERSION } from '../../core/migrations.ts';
import { rekeyOwner } from '../../core/sync.ts';
import { createTask, toggleTaskDone, updateTask } from '../../core/tasks.ts';
import type { Journal } from '../../ports/journal.ts';
import type { StorageAdapter } from '../../ports/storage.ts';
import { deviceId, randomId } from './device.ts';
import { createWorkspaceStore } from './workspaceStore.ts';

const validator = createAjvValidator();

function makeStore(storage: StorageAdapter, node = 'tabA', journal?: Journal) {
  return createWorkspaceStore({
    storage,
    validator,
    ids: createUlidGenerator(),
    node,
    saveDelayMs: 100,
    ...(journal ? { journal } : {}),
  });
}

/** A journal in memory, like localStorage: written at once, survives the "page". */
function memoryJournal(): Journal & { text: string | null } {
  return {
    text: null,
    write(text) {
      this.text = text;
    },
    read() {
      return this.text;
    },
    clear() {
      this.text = null;
    },
  };
}

function addTask(store: ReturnType<typeof makeStore>, title: string, label?: string) {
  let id = '';
  store.getState().apply((ctx, ws) => {
    const result = createTask(ctx, ws, { title, listId: inboxList(ws).id });
    id = result.task.id;
    return result.workspace;
  }, label);
  return id;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('workspace store', () => {
  it('creates and saves a new workspace on first start', async () => {
    const storage = createMemoryStorage();
    const store = makeStore(storage);
    expect(store.getState().status).toBe('loading');
    await store.getState().init();
    expect(store.getState().status).toBe('ready');
    const saved = (await storage.load()) as { owner: string };
    expect(saved.owner).toBe(store.getState().workspace?.owner);
  });

  it('opens the stored workspace once, however often it is asked (the start, then StoreProvider)', async () => {
    const storage = createMemoryStorage();
    await makeStore(storage).getState().init();
    const load = vi.spyOn(storage, 'load');
    const store = makeStore(storage);
    const first = store.getState().init();
    const second = store.getState().init();
    expect(second).toBe(first);
    await Promise.all([first, second, store.getState().init()]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(store.getState().status).toBe('ready');
  });

  it('applies operations in memory immediately and saves after the debounce', async () => {
    const storage = createMemoryStorage();
    const store = makeStore(storage);
    await store.getState().init();
    const id = addTask(store, 'Mow');
    expect(getEntity(store.getState().workspace!, 'tasks', id)?.title).toBe('Mow');
    const before = (await storage.load()) as { entities: { tasks: unknown[] } };
    expect(before.entities.tasks).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(150);
    const after = (await storage.load()) as { entities: { tasks: unknown[] } };
    expect(after.entities.tasks).toHaveLength(1);
  });

  it('flush saves pending changes right away', async () => {
    const storage = createMemoryStorage();
    const store = makeStore(storage);
    await store.getState().init();
    addTask(store, 'Mow');
    await store.getState().flush();
    expect(
      ((await storage.load()) as { entities: { tasks: unknown[] } }).entities.tasks,
    ).toHaveLength(1);
  });

  it('reopens what was saved', async () => {
    const storage = createMemoryStorage();
    const first = makeStore(storage);
    await first.getState().init();
    const id = addTask(first, 'Persisted');
    await first.getState().flush();
    const second = makeStore(storage, 'tabB');
    await second.getState().init();
    expect(getEntity(second.getState().workspace!, 'tasks', id)?.title).toBe('Persisted');
  });

  it('two tabs editing at once both keep their changes', async () => {
    const storage = createMemoryStorage();
    const a = makeStore(storage, 'tabA');
    await a.getState().init();
    await a.getState().flush();
    const b = makeStore(storage, 'tabB');
    await b.getState().init();
    const fromA = addTask(a, 'from A');
    const fromB = addTask(b, 'from B');
    await a.getState().flush();
    await b.getState().flush();
    await a.getState().reloadFromStorage();
    for (const store of [a, b]) {
      const ws = store.getState().workspace!;
      expect(getEntity(ws, 'tasks', fromA)).toBeDefined();
      expect(getEntity(ws, 'tasks', fromB)).toBeDefined();
    }
  });

  it('reads storage back on a save only when another tab saved since (R-FB-94)', async () => {
    const storage = createMemoryStorage();
    let loads = 0;
    const counted: StorageAdapter = {
      ...storage,
      load: () => {
        loads += 1;
        return storage.load();
      },
    };
    const a = makeStore(counted, 'tabA');
    await a.getState().init();
    await a.getState().flush();
    loads = 0;
    addTask(a, 'one');
    await a.getState().flush();
    addTask(a, 'two');
    await a.getState().flush();
    // Nobody else wrote: this tab's copy is what storage holds.
    expect(loads).toBe(0);

    const b = makeStore(storage, 'tabB');
    await b.getState().init();
    const fromB = addTask(b, 'from B');
    await b.getState().flush();
    addTask(a, 'three');
    await a.getState().flush();
    expect(loads).toBe(1);
    expect(getEntity(a.getState().workspace!, 'tasks', fromB)).toBeDefined();
  });

  it('puts right text with half an emoji when it opens, as an edit that syncs', async () => {
    const storage = createMemoryStorage();
    const a = makeStore(storage, 'tabA');
    await a.getState().init();
    const id = addTask(a, 'cut \uD83D');
    await a.getState().flush();
    const b = makeStore(storage, 'tabB');
    await b.getState().init();
    const task = getEntity(b.getState().workspace!, 'tasks', id)!;
    expect(task.title).toBe('cut \uFFFD');
    expect(task._hlc.title! > getEntity(a.getState().workspace!, 'tasks', id)!._hlc.title!).toBe(
      true,
    );
    await b.getState().flush();
    const reopened = makeStore(storage, 'tabC');
    await reopened.getState().init();
    expect(getEntity(reopened.getState().workspace!, 'tasks', id)!.title).toBe('cut \uFFFD');
  });

  it('undo reverts the last labelled action and is a new write', async () => {
    const store = makeStore(createMemoryStorage());
    await store.getState().init();
    const id = addTask(store, 'Mow');
    store.getState().apply((ctx, ws) => toggleTaskDone(ctx, ws, id), 'Task completed');
    expect(store.getState().lastUndoable?.label).toBe('Task completed');
    store.getState().undo();
    expect(getEntity(store.getState().workspace!, 'tasks', id)?.status).toBe('open');
    expect(store.getState().lastUndoable).toBeNull();
    expect(store.getState().undoStack).toHaveLength(0);
  });

  it('undo by id leaves later actions alone', async () => {
    const store = makeStore(createMemoryStorage());
    await store.getState().init();
    const id = addTask(store, 'Mow');
    store.getState().apply((ctx, ws) => updateTask(ctx, ws, id, { title: 'Mow lawn' }), 'Renamed');
    const renamed = store.getState().lastUndoable!.id;
    store.getState().apply((ctx, ws) => updateTask(ctx, ws, id, { priority: 3 }), 'Priority');
    store.getState().undo(renamed);
    expect(getEntity(store.getState().workspace!, 'tasks', id)).toMatchObject({
      title: 'Mow',
      priority: 3,
    });
    store.getState().undo(999);
    store.getState().dismissUndo();
    expect(store.getState().undoStack).toHaveLength(1);
  });

  it('ignores operations that change nothing', async () => {
    const store = makeStore(createMemoryStorage());
    await store.getState().init();
    const before = store.getState().workspace;
    store.getState().apply((_, ws) => ws, 'Nothing');
    expect(store.getState().workspace).toBe(before);
    expect(store.getState().undoStack).toHaveLength(0);
  });

  it('reports newer, older and broken files instead of opening them', async () => {
    const newer = createMemoryStorage();
    await newer.save({ schemaVersion: 99 } as never);
    const a = makeStore(newer);
    await a.getState().init();
    expect(a.getState().status).toBe('needs-app-update');

    const broken = createMemoryStorage();
    await broken.save({ schemaVersion: CURRENT_SCHEMA_VERSION } as never);
    const b = makeStore(broken);
    await b.getState().init();
    expect(b.getState().status).toBe('error');

    const failing: StorageAdapter = {
      kind: 'x',
      load: () => Promise.reject(new Error('disk')),
      save: () => Promise.resolve(),
      clear: () => Promise.resolve(),
      backup: () => Promise.resolve(),
      loadBackup: () => Promise.resolve(null),
      loadMeta: () => Promise.resolve(null),
      saveMeta: () => Promise.resolve(),
      wipe: () => Promise.resolve(),
    };
    const c = makeStore(failing);
    await c.getState().init();
    expect(c.getState().problem).toEqual({ kind: 'error', message: 'disk' });
    expect(() => c.getState().apply((_, ws) => ws)).toThrow('not ready');
    expect(() => c.getState().context()).toThrow('not ready');
  });
});

describe('a device joining an account', () => {
  it('absorbs data without undo or new clocks, and other tabs follow the new owner', async () => {
    const storage = createMemoryStorage();
    const a = makeStore(storage, 'tabA');
    await a.getState().init();
    const b = makeStore(storage, 'tabB');
    await b.getState().init();
    addTask(a, 'Mow', 'Task added');
    await a.getState().flush();
    await b.getState().reloadFromStorage();

    a.getState().absorb((ws) => rekeyOwner(ws, '01JBACCT000000000000000001'));
    expect(a.getState().workspace!.owner).toBe('01JBACCT000000000000000001');
    expect(a.getState().undoStack).toEqual([]);
    expect(a.getState().context().userId).toBe('01JBACCT000000000000000001');
    await a.getState().flush();

    // The other tab saves its old-owner copy: it must not undo the join...
    addTask(b, 'Rake');
    await b.getState().flush();
    expect(((await storage.load()) as { owner: string }).owner).toBe('01JBACCT000000000000000001');
    // ...and when it hears about the save, it switches to the account's copy.
    await b.getState().reloadFromStorage();
    expect(b.getState().workspace!.owner).toBe('01JBACCT000000000000000001');
  });

  /**
   * A store whose storage can be held open, like a busy IndexedDB: while `held.on`, a save stops
   * at its first read, and `held.entered` settles once it is there.
   */
  async function heldStore() {
    const memory = createMemoryStorage();
    let entered: () => void = () => undefined;
    const held = {
      on: false,
      entered: Promise.resolve(),
      release: (): void => undefined,
      hold() {
        held.on = true;
        held.entered = new Promise<void>((resolve) => (entered = resolve));
      },
    };
    const storage: StorageAdapter = {
      ...memory,
      loadMeta: async (key) => {
        if (held.on) {
          held.on = false;
          entered();
          await new Promise<void>((resolve) => (held.release = resolve));
        }
        return memory.loadMeta(key);
      },
    };
    // One save at a time, as the browser's 'pecklist-save' lock does.
    let queue: Promise<unknown> = Promise.resolve();
    const store = createWorkspaceStore({
      storage,
      validator,
      ids: createUlidGenerator(),
      node: 'tabA',
      saveDelayMs: 100,
      withLock: <T>(run: () => Promise<T>) => {
        const next = queue.then(run);
        queue = next.catch(() => undefined);
        return next;
      },
    });
    await store.getState().init();
    return { store, memory, held };
  }

  it('keeps the account copy when the join lands while a save waits on storage', async () => {
    // QA, 2026-11-20: a fresh browser changed a setting as it linked; the save that change
    // started put the device's own copy back over the joined one, and the next push sent its
    // starter inbox, profile and settings under the device's id: "did not accept 3 of your changes".
    const account = '01JBACCT000000000000000001';
    const { store, memory, held } = await heldStore();
    addTask(store, 'Mow');
    held.hold();
    const saving = store.getState().flush();
    await held.entered;
    store.getState().absorb((ws) => rekeyOwner(ws, account));
    held.release();
    await saving;
    const ws = store.getState().workspace!;
    expect(ws.owner).toBe(account);
    expect(ws.entities.users.map((user) => user.id)).toEqual([account]);
    expect(ws.entities.settings.map((settings) => settings.userId)).toEqual([account]);
    expect(store.getState().context().userId).toBe(account);
    await store.getState().flush();
    expect(((await memory.load()) as { owner: string }).owner).toBe(account);
  });

  it('keeps a start-over when it lands while a save waits on storage', async () => {
    const { store, memory, held } = await heldStore();
    addTask(store, 'Mow');
    held.hold();
    const saving = store.getState().flush();
    await held.entered;
    // The account's data from the server, without what this device had.
    const before = store.getState().workspace!;
    const fresh = { ...before, entities: { ...before.entities, tasks: [] } };
    const resetting = store.getState().reset(fresh);
    held.release();
    await Promise.all([saving, resetting]);
    expect(store.getState().workspace!.entities.tasks).toEqual([]);
    await vi.advanceTimersByTimeAsync(150);
    expect(((await memory.load()) as { entities: { tasks: unknown[] } }).entities.tasks).toEqual(
      [],
    );
  });
});

describe('upgrading stored data', () => {
  it('backs up an older workspace, then upgrades and opens it', async () => {
    const storage = createMemoryStorage();
    const fresh = makeStore(createMemoryStorage());
    await fresh.getState().init();
    const current = fresh.getState().workspace!;
    const legacy = structuredClone(current) as unknown as {
      schemaVersion: number;
      entities: { tasks: Record<string, unknown>[] };
    };
    legacy.schemaVersion = 1;
    for (const task of legacy.entities.tasks) delete task.progress;
    await storage.save(legacy as never);

    const store = makeStore(storage);
    await store.getState().init();
    expect(store.getState().status).toBe('needs-upgrade');
    await store.getState().upgrade();
    expect(store.getState().status).toBe('ready');
    expect(store.getState().workspace!.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(await storage.loadBackup('workspace.v1.bak.json')).toEqual(legacy);
    expect((await storage.load()) as { schemaVersion: number }).toMatchObject({
      schemaVersion: CURRENT_SCHEMA_VERSION,
    });
  });
});

describe('device ids', () => {
  it('keeps one device id and makes valid random ids', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => void values.set(k, v),
    };
    const first = deviceId(storage);
    expect(first).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(deviceId(storage)).toBe(first);
    expect(deviceId(null)).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(randomId(4, () => 0)).toBe('AAAA');
  });

  // A save that failed (storage full, the database closed under it) was dropped without a word:
  // nothing was waiting to be saved any more, so nothing tried again, and the change lived only
  // in this tab's memory until the next edit (2026-12-24 review).
  it('tries a failed save again, and a flush still has it to save', async () => {
    const memory = createMemoryStorage();
    let failing = false;
    const storage: StorageAdapter = {
      ...memory,
      save: async (workspace) => {
        if (failing) throw new Error('QuotaExceededError');
        return memory.save(workspace);
      },
    };
    const store = makeStore(storage);
    await store.getState().init();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    failing = true;
    const id = addTask(store, 'Kept');
    await vi.advanceTimersByTimeAsync(150);
    const storedIds = async () =>
      ((await memory.load()) as { entities: { tasks: { id: string }[] } }).entities.tasks.map(
        (task) => task.id,
      );
    expect(await storedIds()).not.toContain(id);
    expect(logged).toHaveBeenCalled();
    // Still failing: a flush says so, and the change stays waiting.
    await expect(store.getState().flush()).rejects.toThrow('QuotaExceededError');
    // Storage works again: the save comes by itself.
    failing = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await storedIds()).toContain(id);
    logged.mockRestore();
  });

  it('keeps a change made while it reads storage back for another tab', async () => {
    const memory = createMemoryStorage();
    let release: () => void = () => undefined;
    let slow = false;
    const storage: StorageAdapter = {
      ...memory,
      load: async () => {
        if (slow) await new Promise<void>((resolve) => (release = resolve));
        return memory.load();
      },
    };
    const store = makeStore(storage);
    await store.getState().init();
    await store.getState().flush();
    // Another tab saved a task of its own.
    const other = makeStore(memory, 'tabB');
    await other.getState().init();
    addTask(other, 'From the other tab');
    await other.getState().flush();

    slow = true;
    const reading = store.getState().reloadFromStorage();
    addTask(store, 'Typed meanwhile');
    release();
    await reading;
    expect(
      store
        .getState()
        .workspace!.entities.tasks.map((task) => task.title)
        .sort(),
    ).toEqual(['From the other tab', 'Typed meanwhile']);
  });

  it('keeps a change made while a save is waiting on storage', async () => {
    const memory = createMemoryStorage();
    let release: () => void = () => undefined;
    let slow = false;
    // A storage whose reads can be held open, like a busy IndexedDB.
    const storage: StorageAdapter = {
      ...memory,
      load: async () => {
        if (slow) await new Promise<void>((resolve) => (release = resolve));
        return memory.load();
      },
    };
    const store = makeStore(storage);
    await store.getState().init();
    const first = addTask(store, 'First');
    slow = true;
    const saving = store.getState().flush();
    // The save is waiting on storage; a change comes in now.
    const second = addTask(store, 'Second');
    release();
    await saving;
    const titles = () =>
      store
        .getState()
        .workspace!.entities.tasks.map((task) => task.title)
        .sort();
    expect(titles()).toEqual(['First', 'Second']);
    slow = false;
    await vi.advanceTimersByTimeAsync(150);
    const stored = (await memory.load()) as { entities: { tasks: { id: string }[] } };
    expect(stored.entities.tasks.map((task) => task.id).sort()).toEqual([first, second].sort());
  });

  describe('closing the page before a save finishes', () => {
    it('keeps the change through the journal', async () => {
      const storage = createMemoryStorage();
      const journal = memoryJournal();
      const store = makeStore(storage, 'tabA', journal);
      await store.getState().init();
      const id = addTask(store, 'Delete me later');
      await store.getState().flush();
      store.getState().apply((ctx, ws) => updateTask(ctx, ws, id, { title: 'Renamed' }));
      // The page goes away: only the synchronous journal write happens.
      store.getState().journal();
      expect(JSON.parse(journal.text!).entities.tasks).toHaveLength(1);

      const reopened = makeStore(storage, 'tabA2', journal);
      await reopened.getState().init();
      expect(getEntity(reopened.getState().workspace!, 'tasks', id)?.title).toBe('Renamed');
      // Saved for real, then the journal goes.
      await vi.advanceTimersByTimeAsync(150);
      expect(journal.text).toBeNull();
      const stored = (await storage.load()) as { entities: { tasks: { title: string }[] } };
      expect(stored.entities.tasks.map((task) => task.title)).toEqual(['Renamed']);
    });

    it('writes nothing when everything is saved', async () => {
      const journal = memoryJournal();
      const store = makeStore(createMemoryStorage(), 'tabA', journal);
      await store.getState().init();
      store.getState().journal();
      expect(journal.text).toBeNull();
    });

    it("another tab's save takes the journal in instead of losing it", async () => {
      const storage = createMemoryStorage();
      const journal = memoryJournal();
      const closing = makeStore(storage, 'tabA', journal);
      await closing.getState().init();
      const open = makeStore(storage, 'tabB', journal);
      await open.getState().init();
      const id = addTask(closing, 'From the closing tab');
      closing.getState().journal();

      addTask(open, 'From the open tab');
      await open.getState().flush();
      expect(journal.text).toBeNull();
      const stored = (await storage.load()) as { entities: { tasks: { id: string }[] } };
      expect(stored.entities.tasks.map((task) => task.id)).toContain(id);
    });

    it('ignores a journal left by another account', async () => {
      const journal = memoryJournal();
      journal.write(
        JSON.stringify({
          owner: 'someone-else',
          schemaVersion: CURRENT_SCHEMA_VERSION,
          entities: {},
        }),
      );
      const store = makeStore(createMemoryStorage(), 'tabA', journal);
      await store.getState().init();
      expect(store.getState().status).toBe('ready');
    });
  });
});

// Plan C: the last-seen start screen (startup/startSnapshot.ts) must never outlive the workspace
// it showed.
describe('what the workspace showed', () => {
  async function storeWatching() {
    const forgetShown = vi.fn();
    const store = createWorkspaceStore({
      storage: createMemoryStorage(),
      validator,
      ids: createUlidGenerator(),
      node: 'tabA',
      saveDelayMs: 100,
      forgetShown,
    });
    await store.getState().init();
    return { store, forgetShown };
  }

  it('is forgotten on sign-out and on starting over (the workspace is replaced)', async () => {
    const { store, forgetShown } = await storeWatching();
    await store.getState().forget();
    expect(forgetShown).toHaveBeenCalledTimes(1);

    const fresh = store.getState().workspace!;
    await store.getState().reset(fresh);
    expect(forgetShown).toHaveBeenCalledTimes(2);
  });

  it('is forgotten when the workspace becomes someone else', async () => {
    const { store, forgetShown } = await storeWatching();
    store.getState().absorb((ws) => rekeyOwner(ws, '01JBACCT000000000000000009'));
    expect(forgetShown).toHaveBeenCalledTimes(1);
  });

  it('stays through everyday changes', async () => {
    const { store, forgetShown } = await storeWatching();
    addTask(store, 'Mow');
    store.getState().absorb((ws) => ws);
    await store.getState().flush();
    expect(forgetShown).not.toHaveBeenCalled();
  });
});
