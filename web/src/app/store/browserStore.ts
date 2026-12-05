// Composition root for the browser: wires the real adapters into the store and the sync engine.
import { createAjvValidator } from '../../adapters/ajv-validator.ts';
import { createHttpSync } from '../../adapters/http-sync.ts';
import { createIndexedDbBlobs } from '../../adapters/indexeddb-blobs.ts';
import { createIndexedDbStorage } from '../../adapters/indexeddb-storage.ts';
import { createLocalJournal } from '../../adapters/local-journal.ts';
import { createMemoryStorage } from '../../adapters/memory-storage.ts';
import { createUlidGenerator } from '../../adapters/ulid-ids.ts';
import { t } from '../i18n/i18n.ts';
import { CARRY_API, nativeShell } from '../native/shell.ts';
import { browserPush, notifier } from '../reminders/notifier.ts';
import { clearStartSnapshot } from '../startup/startSnapshot.ts';
import { createSyncEngine, type PhoneTasks, type SyncEngine } from '../sync/syncEngine.ts';
import { tabNodeId } from './device.ts';
import { pickedStorage } from './nativeMigration.ts';
import { takeViewAs, type ViewAs } from './viewAs.ts';
import { createWorkspaceStore, type WorkspaceStore } from './workspaceStore.ts';

const CHANNEL = 'pecklist';

/** Run `work` holding a lock shared by every tab (Web Locks), or directly where there are none. */
const lock =
  (name: string) =>
  <T>(work: () => Promise<T>): Promise<T> =>
    navigator.locks ? navigator.locks.request(name, work) : work();

type BrowserApp = ReturnType<typeof createBrowserApp>;
let made: BrowserApp | null = null;

/**
 * This page's store and sync engine, made once: the start makes them before the first render, to
 * open the workspace while the page is still loading (main.tsx), and App takes the same ones.
 */
export function browserApp(): BrowserApp {
  return (made ??= createBrowserApp());
}

export function createBrowserApp(): {
  store: WorkspaceStore;
  sync: SyncEngine;
  viewAs: ViewAs | null;
} {
  const viewAs = takeViewAs();
  if (viewAs) return createViewAsApp(viewAs);
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  void navigator.storage?.persist?.();
  // The Android app's own storage once its data has moved there (PL-070), else IndexedDB.
  const storage = pickedStorage() ?? createIndexedDbStorage();
  const node = tabNodeId();
  const store = createWorkspaceStore({
    storage,
    validator: createAjvValidator(),
    ids: createUlidGenerator(),
    node,
    withLock: lock('pecklist-save'),
    notify: () => channel?.postMessage('saved'),
    journal: createLocalJournal(),
    forgetShown: clearStartSnapshot,
  });
  // Another tab saved: take in what it wrote. A channel never hears its own messages, so this
  // tab's saves do not come back to it (one listener of its own on the same channel name did,
  // and reloaded the whole workspace after every save, R-FB-94).
  if (channel) channel.onmessage = () => void store.getState().reloadFromStorage();
  // The server that served this page, if it is a PeckList server (a static host is not).
  const sync = createSyncEngine({
    transport: createHttpSync('', undefined, node),
    device: node,
    workspace: store,
    storage,
    blobs: createIndexedDbBlobs(),
    withLock: lock('pecklist-sync'),
    onSignedOut: forgetThisDevice,
    phoneTasks: phoneTasks(),
  });
  return { store, sync, viewAs: null };
}

/**
 * The Android app's "this device only" tasks, handed over when it connected to this server (shell
 * api 6, PL-070). Nothing in a browser or an older app.
 */
function phoneTasks(): PhoneTasks {
  const shell = async () => {
    const native = nativeShell();
    if (!native) return null;
    const info = await native.info();
    return info.api >= CARRY_API ? native : null;
  };
  return {
    peek: async () => (await shell())?.carried() ?? null,
    clear: async () => {
      await (await shell())?.clearCarried();
    },
    label: t('join.phoneUndo'),
  };
}

/**
 * Signed out: this browser stops getting the person's pushes, and the Android app drops the
 * reminders it set ahead (their titles would still show). A browser without a service worker
 * never answers, so neither may hold up the sign-out for long.
 */
async function forgetThisDevice(): Promise<void> {
  const giveUp = new Promise<void>((resolve) => setTimeout(resolve, 3000));
  await Promise.race([
    Promise.allSettled([browserPush().unsubscribe(), notifier().scheduleAhead?.([])]),
    giveUp,
  ]);
}

/**
 * A super admin viewing the app as someone (spec: impersonation): everything in memory, so none of
 * that person's data is written to this device, and the admin's own copy is never touched. It only
 * looks: the engine never pushes, so nothing reaches their account either (audit C4). Every
 * request carries the tab's token; live events need a header EventSource cannot send, so the
 * engine syncs on its timer instead.
 */
function createViewAsApp(viewAs: ViewAs): {
  store: WorkspaceStore;
  sync: SyncEngine;
  viewAs: ViewAs;
} {
  const node = tabNodeId();
  const storage = createMemoryStorage();
  const store = createWorkspaceStore({
    storage,
    validator: createAjvValidator(),
    ids: createUlidGenerator(),
    node,
  });
  const http = createHttpSync(
    '',
    (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('X-PeckList-Impersonate', viewAs.token);
      return fetch(input, { ...init, headers });
    },
    node,
  );
  const { events, admin, account, ...transport } = http;
  void events;
  void admin;
  void account;
  const sync = createSyncEngine({
    transport,
    device: node,
    workspace: store,
    storage,
    readOnly: true,
  });
  return { store, sync, viewAs };
}
