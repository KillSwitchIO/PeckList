import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAjvValidator } from '../adapters/ajv-validator.ts';
import { createMemoryStorage } from '../adapters/memory-storage.ts';
import { createUlidGenerator } from '../adapters/ulid-ids.ts';
import { FetchAhead } from './FetchAhead.tsx';
import { AppProviders } from './providers.tsx';
import { createWorkspaceStore } from './store/workspaceStore.ts';

// Startup (2026-12-04): what loads on first use is fetched once the workspace is open, not while the
// start still waits for it, where twenty chunks ran alongside the store's read.

/** A store whose stored workspace arrives only when `release` is called. */
function slowStore() {
  const storage = createMemoryStorage();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const load = storage.load.bind(storage);
  storage.load = async () => {
    await held;
    return load();
  };
  const store = createWorkspaceStore({
    storage,
    validator: createAjvValidator(),
    ids: createUlidGenerator(),
    node: 'test',
  });
  return { store, release };
}

describe('fetching ahead at the start', () => {
  afterEach(() => vi.useRealTimers());

  it('waits for the open workspace, then fetches once the page is idle', async () => {
    vi.useFakeTimers();
    const load = vi.fn(() => Promise.resolve());
    const { store, release } = slowStore();
    render(
      <AppProviders store={store}>
        <FetchAhead loads={[load]} />
      </AppProviders>,
    );
    // The store is still reading: long past the idle wait, nothing is fetched.
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(store.getState().status).toBe('loading');
    expect(load).not.toHaveBeenCalled();

    release();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(store.getState().status).toBe('ready');
    // Not in the same moment the lists render: once the page is idle.
    expect(load).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('lets a failed fetch go: what failed loads again when it is wanted', async () => {
    vi.useFakeTimers();
    const failing = vi.fn(() => Promise.reject(new Error('offline')));
    const next = vi.fn(() => Promise.resolve());
    const { store, release } = slowStore();
    release();
    render(
      <AppProviders store={store}>
        <FetchAhead loads={[failing, next]} />
      </AppProviders>,
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(failing).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
