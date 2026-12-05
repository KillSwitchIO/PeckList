import { act, cleanup, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { getEntity, putEntity } from '../../core/collections.ts';
import { updateEntity } from '../../core/ops.ts';
import { SyncFailure, type ServerInfo } from '../../ports/sync.ts';
import { createMemoryStorage } from '../../adapters/memory-storage.ts';
import { FakeBackend } from '../../test/fakeTransport.ts';
import { createSyncEngine } from '../sync/syncEngine.ts';
import { NO_SERVER } from '../sync/syncContext.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';

// Plan C (QA, 0.18.0-rc.2): at a start the last-seen screen shows the person's picture and the
// sync cloud. The live top bar draws both from its first frame, before the server says who is
// signed in, so nothing turns grey, goes or moves when the live screen takes its place.

/**
 * A start whose server has not answered yet; `answer` lets it answer (null: no server). `signedIn`:
 * the workspace is the account last signed in on this browser.
 */
async function startAsking(signedIn: boolean, reminderShownFor?: 'me' | 'someone else') {
  const store = testStore();
  await store.getState().init();
  store.getState().apply((ctx, ws) => {
    const me = getEntity(ws, 'users', ws.owner)!;
    return putEntity(
      ws,
      'users',
      // As a server without PUBLIC_URL makes it: no host to tell it from a local one.
      updateEntity(ctx, me, {
        displayName: 'Sam Rivers',
        avatarColor: '#F4B6C2',
        homeServer: 'local',
      }),
    );
  });
  const storage = createMemoryStorage();
  const owner = store.getState().workspace!.owner;
  if (signedIn) {
    localStorage.setItem('pecklist.lastAccount', JSON.stringify({ id: owner, authMode: 'local' }));
  }
  if (reminderShownFor) {
    localStorage.setItem(
      'pecklist.supporterReminder.shownFor',
      reminderShownFor === 'me' ? owner : 'someone-else',
    );
  }
  let answer: (info: ServerInfo | null) => void = () => undefined;
  const asked = new Promise<ServerInfo | null>((resolve) => (answer = resolve));
  const sync = createSyncEngine({
    transport: { ...NO_SERVER, info: () => asked },
    workspace: store,
    storage,
  });
  await renderApp('/today', store, sync);
  await screen.findByRole('heading', { name: 'Today' });
  return { sync, answer };
}

/** The cloud's place while the server is asked: there, at its size, nothing to press or read. */
const cloudPlace = () => document.querySelector('header button[disabled][aria-hidden="true"] svg');

beforeEach(() => {
  localStorage.clear();
  mockViewport('desktop');
});

describe('the top bar at a start, before the server answers', () => {
  it("shows a server account's picture and keeps the cloud's place", async () => {
    const { sync, answer } = await startAsking(true);
    expect(sync.getState().phase).toBe('checking');

    const profile = await screen.findByRole('button', { name: 'Account: Sam Rivers' });
    expect(profile).toHaveTextContent('SR');
    expect(cloudPlace()).not.toBeNull();

    // No server after all: the place goes with the answer.
    await act(async () => answer(null));
    await waitFor(() => expect(sync.getState().phase).toBe('standalone'));
    expect(cloudPlace()).toBeNull();
  });

  it('leaves a workspace kept on this device as it was: no picture yet and no cloud', async () => {
    const { sync } = await startAsking(false);
    expect(sync.getState().phase).toBe('checking');

    expect(screen.getByRole('button', { name: 'Your account' })).toBeInTheDocument();
    expect(cloudPlace()).toBeNull();
  });
});

describe('the sidebar at a start, before the server answers (QA, 0.18.0-rc.2)', () => {
  it('shows the supporter reminder as the last answer did for this workspace, so nothing below it moves', async () => {
    await startAsking(true, 'me');
    expect(await screen.findByRole('button', { name: 'Hide the reminder' })).toBeInTheDocument();
  });

  it("not for another workspace's last answer, nor with no answer yet", async () => {
    await startAsking(true, 'someone else');
    expect(screen.queryByRole('button', { name: 'Hide the reminder' })).toBeNull();
    cleanup();
    await startAsking(true);
    expect(screen.queryByRole('button', { name: 'Hide the reminder' })).toBeNull();
  });
});

describe('the shared views at a start, before the server answers (QA, 0.18.0-rc.2)', () => {
  it('are in the sidebar for an account that signs in here, so the lists below stay put', async () => {
    await startAsking(true);
    expect(await screen.findByText('Assigned to me')).toBeInTheDocument();
    expect(screen.getByText('Shared with me')).toBeInTheDocument();
  });

  it('not for a workspace kept on this device', async () => {
    await startAsking(false);
    expect(screen.queryByText('Assigned to me')).toBeNull();
  });
});

describe('an offline start of an account that signs in here', () => {
  it('keeps its picture and shared views, and shows the offline cloud, not its place', async () => {
    const store = testStore();
    await store.getState().init();
    const owner = store.getState().workspace!.owner;
    store
      .getState()
      .apply((ctx, ws) =>
        putEntity(
          ws,
          'users',
          updateEntity(ctx, getEntity(ws, 'users', owner)!, { displayName: 'Sam Rivers' }),
        ),
      );
    localStorage.setItem('pecklist.lastAccount', JSON.stringify({ id: owner, authMode: 'local' }));
    const storage = createMemoryStorage();
    await storage.saveMeta('sync', { account: owner });
    const sync = createSyncEngine({
      transport: { ...NO_SERVER, info: () => Promise.reject(new SyncFailure('offline', 'down')) },
      workspace: store,
      storage,
    });
    await renderApp('/today', store, sync);
    await waitFor(() => expect(sync.getState().status).toBe('offline'));
    expect(sync.getState()).toMatchObject({ phase: 'ready', account: null });

    expect(screen.getByRole('button', { name: 'Account: Sam Rivers' })).toBeInTheDocument();
    expect(screen.getByText('Assigned to me')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Sync: / })).toBeInTheDocument();
    expect(cloudPlace()).toBeNull();
  });
});

describe('the account noted for the next start', () => {
  it('is noted once signed in and gone at a sign-out', async () => {
    const backend = new FakeBackend();
    backend.addAccount('sam', 'a long enough password');
    const transport = backend.device();
    transport.session = 'sam';
    const store = testStore();
    const sync = createSyncEngine({
      transport,
      workspace: store,
      storage: createMemoryStorage(),
      debounceMs: 60_000,
      intervalMs: 600_000,
    });
    await renderApp('/today', store, sync);
    await waitFor(() => expect(sync.getState().phase).toBe('ready'));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem('pecklist.lastAccount') ?? 'null')).toEqual({
        id: sync.getState().account!.id,
        authMode: 'local',
      }),
    );

    await waitFor(() =>
      expect(localStorage.getItem('pecklist.supporterReminder.shownFor')).not.toBeNull(),
    );

    await act(() => sync.getState().signOut({ discard: true }));
    await waitFor(() => expect(localStorage.getItem('pecklist.lastAccount')).toBeNull());
    // Nor whose workspace the supporter reminder showed for (Security N1).
    expect(localStorage.getItem('pecklist.supporterReminder.shownFor')).toBeNull();
  });
});
