import { Fragment, useState, type ComponentType, type ReactNode } from 'react';
import { ThisOrAllHost } from './repeat/ThisOrAllHost.tsx';
import { StatusGate } from './StatusGate.tsx';
import { StoreProvider } from './store/StoreProvider.tsx';
import type { WorkspaceStore } from './store/workspaceStore.ts';
import { standaloneSync, SyncContext } from './sync/syncContext.ts';
import type { SyncEngine } from './sync/syncEngine.ts';
import { SyncProvider } from './sync/SyncProvider.tsx';
import { ThemeModeProvider } from './theme/ThemeModeProvider.tsx';
import { WorkspaceTheme } from './theme/WorkspaceTheme.tsx';

/**
 * Providers shared by the real app and tests. Without a `sync` engine the app runs standalone
 * (no server), as a plain PWA does.
 */
export function AppProviders({
  store,
  sync,
  frame: Frame = Fragment,
  children,
}: {
  store: WorkspaceStore;
  sync?: SyncEngine;
  /**
   * Goes around the app whatever state the workspace and the session are in (the update frame:
   * a page that cannot open its data is the one that most needs the new version).
   */
  frame?: ComponentType<{ children: ReactNode }>;
  children: ReactNode;
}) {
  const [engine] = useState(() => sync ?? standaloneSync(store));
  return (
    <ThemeModeProvider>
      <StoreProvider store={store}>
        <SyncContext.Provider value={engine}>
          <Frame>
            <StatusGate>
              <WorkspaceTheme>
                <SyncProvider engine={engine}>
                  {children}
                  <ThisOrAllHost />
                </SyncProvider>
              </WorkspaceTheme>
            </StatusGate>
          </Frame>
        </SyncContext.Provider>
      </StoreProvider>
    </ThemeModeProvider>
  );
}
