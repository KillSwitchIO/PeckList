import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testStore } from '../../test/renderApp.tsx';
import { SyncContext, standaloneSync } from '../sync/syncContext.ts';
import { StoreContext } from '../store/hooks.ts';
import { UpdateFrame, UpdatePrompt as Placed } from './UpdatePrompt.tsx';

const serverInfo = { name: 'PeckList', version: '0.0.1', schemaVersion: 1 };

/** The frame with no app in it draws the prompt itself. */
const UpdatePrompt = () => <UpdateFrame>{null}</UpdateFrame>;

const registration = { update: vi.fn(() => Promise.resolve()) };
const state = {
  needRefresh: false,
  offlineReady: false,
  setNeedRefresh: vi.fn(),
  setOfflineReady: vi.fn(),
  updateServiceWorker: vi.fn(() => Promise.resolve()),
};

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (options?: { onRegisteredSW?: (url: string, found: unknown) => void }) => {
    // As the real one does: once, after the page has started.
    useEffect(() => {
      options?.onRegisteredSW?.('/sw.js', registration);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return {
      needRefresh: [state.needRefresh, state.setNeedRefresh],
      offlineReady: [state.offlineReady, state.setOfflineReady],
      updateServiceWorker: state.updateServiceWorker,
    };
  },
}));

beforeEach(() => {
  state.needRefresh = false;
  state.offlineReady = false;
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function withSync() {
  const store = testStore();
  const engine = standaloneSync(store);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <StoreContext.Provider value={store}>
      <SyncContext.Provider value={engine}>{children}</SyncContext.Provider>
    </StoreContext.Provider>
  );
  return { engine, store, wrapper };
}

/** The Web Locks of a browser with `tabs` tabs of the app open. */
function tabsOpen(tabs: number) {
  vi.stubGlobal('navigator', {
    ...navigator,
    locks: {
      request: () => new Promise(() => undefined),
      query: () =>
        Promise.resolve({
          held: Array.from({ length: tabs }, () => ({ name: 'pecklist-open-tab' })),
        }),
    },
  });
}

function show(state: 'hidden' | 'visible') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('UpdatePrompt', () => {
  it('renders nothing when there is no update', () => {
    render(<UpdatePrompt />, withSync());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('looks for a new version every hour while open, and stops when it goes away', () => {
    vi.useFakeTimers();
    const hour = 60 * 60 * 1000;
    const { unmount } = render(<UpdatePrompt />, withSync());
    vi.advanceTimersByTime(hour);
    expect(registration.update).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(hour);
    expect(registration.update).toHaveBeenCalledTimes(2);
    unmount();
    vi.advanceTimersByTime(3 * hour);
    expect(registration.update).toHaveBeenCalledTimes(2);
  });

  it('looks for the update at once when the server was already ahead at registering', () => {
    const { engine, wrapper } = withSync();
    engine.setState({ status: 'app-update' });
    render(<UpdatePrompt />, { wrapper });
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('offers the update and applies it', async () => {
    state.needRefresh = true;
    render(<UpdatePrompt />, withSync());
    expect(screen.getByText('A new version of PeckList is available.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(state.updateServiceWorker).toHaveBeenCalledWith(true);
  });

  it('tells the user when offline mode is ready and can be dismissed', async () => {
    state.offlineReady = true;
    render(<UpdatePrompt />, withSync());
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(state.setOfflineReady).toHaveBeenCalledWith(false);
    expect(state.setNeedRefresh).toHaveBeenCalledWith(false);
  });

  it('says so plainly when the server moved on and syncing stopped, and looks for the update at once', async () => {
    const { engine, wrapper } = withSync();
    render(<UpdatePrompt />, { wrapper });
    expect(screen.queryByText(/keep syncing/)).toBeNull();
    act(() => engine.setState({ status: 'app-update' }));
    expect(
      screen.getByText('PeckList was updated on the server. Update this app to keep syncing.'),
    ).toBeInTheDocument();
    expect(registration.update).toHaveBeenCalled();
    // Later hides it until the next time.
    await userEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByText(/keep syncing/)).toBeNull();
  });

  // 2026-12-24 review: the prompt sat inside the part of the app that waits for the workspace, so
  // the page saying "this app is too old for your data" never looked for the new one, and its
  // Reload button loaded the same old app again while the new one waited.
  it('looks for the new version, and switches to it unasked, when the data is ahead of the app', () => {
    const { store, wrapper } = withSync();
    store.setState({ status: 'needs-app-update' });
    const { rerender } = render(<UpdatePrompt />, { wrapper });
    expect(registration.update).toHaveBeenCalledTimes(1);
    expect(state.updateServiceWorker).not.toHaveBeenCalled();
    state.needRefresh = true;
    rerender(<UpdatePrompt />);
    expect(state.updateServiceWorker).toHaveBeenCalledWith(true);
  });

  it('looks again on coming back to the app and on coming back online, but not every time', () => {
    vi.useFakeTimers();
    render(<UpdatePrompt />, withSync());
    show('hidden');
    vi.advanceTimersByTime(60 * 1000);
    show('visible');
    expect(registration.update).not.toHaveBeenCalled();
    show('hidden');
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(registration.update).not.toHaveBeenCalled();
    show('visible');
    expect(registration.update).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online'));
    expect(registration.update).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(6 * 60 * 1000);
    window.dispatchEvent(new Event('online'));
    expect(registration.update).toHaveBeenCalledTimes(2);
  });

  it('looks at once when the server runs another build than this page', () => {
    const { engine, wrapper } = withSync();
    render(<UpdatePrompt />, { wrapper });
    expect(registration.update).not.toHaveBeenCalled();
    act(() => engine.setState({ server: { ...serverInfo, version: __APP_VERSION__ } }));
    expect(registration.update).not.toHaveBeenCalled();
    act(() => engine.setState({ server: { ...serverInfo, version: '0.0.1' } }));
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  describe('switching without asking', () => {
    it('does, for a version found waiting as the page starts, in the only tab', async () => {
      tabsOpen(1);
      vi.spyOn(performance, 'now').mockReturnValue(1500);
      state.needRefresh = true;
      render(<UpdatePrompt />, withSync());
      await vi.waitFor(() => expect(state.updateServiceWorker).toHaveBeenCalledWith(true));
    });

    it('asks instead when another tab is open, or the page has been in use', async () => {
      tabsOpen(2);
      vi.spyOn(performance, 'now').mockReturnValue(1500);
      state.needRefresh = true;
      const first = render(<UpdatePrompt />, withSync());
      await act(() => Promise.resolve());
      expect(state.updateServiceWorker).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Update' })).toBeInTheDocument();
      first.unmount();

      tabsOpen(1);
      vi.spyOn(performance, 'now').mockReturnValue(5 * 60 * 1000);
      render(<UpdatePrompt />, withSync());
      await act(() => Promise.resolve());
      expect(state.updateServiceWorker).not.toHaveBeenCalled();
    });

    it('does once the app has been out of sight for a minute, unless something is being written', async () => {
      vi.useFakeTimers();
      tabsOpen(1);
      vi.spyOn(performance, 'now').mockReturnValue(5 * 60 * 1000);
      state.needRefresh = true;
      render(
        <>
          <input aria-label="Title" />
          <UpdatePrompt />
        </>,
        withSync(),
      );
      const title = screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' });
      title.focus();
      title.value = 'Mow the';
      show('hidden');
      await vi.advanceTimersByTimeAsync(61 * 1000);
      expect(state.updateServiceWorker).not.toHaveBeenCalled();

      // Back, finished, and away again.
      show('visible');
      title.value = '';
      show('hidden');
      await vi.advanceTimersByTimeAsync(30 * 1000);
      expect(state.updateServiceWorker).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(31 * 1000);
      expect(state.updateServiceWorker).toHaveBeenCalledWith(true);
    });
  });

  it('is drawn once: where the app places it, or by the frame when the app is not showing', () => {
    state.needRefresh = true;
    const { wrapper } = withSync();
    const { rerender } = render(
      <UpdateFrame>
        <div data-testid="app">
          <Placed />
        </div>
      </UpdateFrame>,
      { wrapper },
    );
    expect(screen.getAllByRole('button', { name: 'Update' })).toHaveLength(1);
    expect(within(screen.getByTestId('app')).getByRole('button', { name: 'Update' })).toBeVisible();
    rerender(<UpdateFrame>{null}</UpdateFrame>);
    expect(screen.getAllByRole('button', { name: 'Update' })).toHaveLength(1);
  });
});
