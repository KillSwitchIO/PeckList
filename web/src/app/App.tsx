import { useEffect, useState } from 'react';
import { BrowserRouter } from 'react-router';
import { BackgroundCheckPrompt } from './native/BackgroundCheck.tsx';
import { NativeFirstRun } from './native/FirstRun.tsx';
import { NotificationOpen } from './native/NotificationOpen.tsx';
import { KeyboardFiles } from './native/KeyboardFiles.tsx';
import { ListShortcuts } from './native/listShortcuts.ts';
import { PhoneChannelSync } from './native/phoneChannels.ts';
import { NativeLanguage } from './native/nativeLanguage.ts';
import { NativeClock } from './native/nativeClock.ts';
import { PushClock } from './reminders/PushClock.tsx';
import { SaveSignIn } from './native/saveSignIn.ts';
import { WidgetFeed } from './native/widgetFeed.ts';
import { installBackHandler } from './native/back.ts';
import { forgetServiceWorker, isBundledApp, nativeShell } from './native/shell.ts';
import { AppProviders } from './providers.tsx';
import { UpdatePrompt } from './pwa/UpdatePrompt.tsx';
import { preloadEditor } from './editor/preloadEditor.ts';
import { preloadPages } from './lazyPages.ts';
import { preloadQuickAddParser } from './tasks/quickAddParser.ts';
import { loadSymbolCatalog } from './lists/listSymbols.ts';
import { AppRoutes } from './routes.tsx';
import { CrashBoundary, NativeCrashOffer } from './telemetry/CrashBoundary.tsx';
import { browserApp } from './store/browserStore.ts';
import { ViewAsContext } from './store/viewAs.ts';
import { ViewAsBanner } from './sync/ViewAsBanner.tsx';

const bundled = isBundledApp();
if (bundled) forgetServiceWorker();
if (nativeShell()) installBackHandler();

export function App() {
  const [{ store, sync, viewAs }] = useState(browserApp);
  // Once the lists are up and the page is idle, fetch what loads on first use (R-FB-94): the
  // pages split off the first load, and the notes editor, so the first task opened is quick too.
  useEffect(() => {
    const later = (work: () => void) =>
      typeof requestIdleCallback === 'function'
        ? requestIdleCallback(work, { timeout: 5000 })
        : setTimeout(work, 2000);
    // Only ahead of time: what fails here is fetched again when it is wanted.
    later(() => {
      // Quick add's date parser too, so it reads dates offline on a page without a service worker.
      for (const fetchAhead of [
        preloadEditor,
        preloadPages,
        loadSymbolCatalog,
        preloadQuickAddParser,
      ]) {
        fetchAhead().catch(() => undefined);
      }
    });
  }, []);
  return (
    <ViewAsContext.Provider value={viewAs}>
      <AppProviders store={store} sync={sync}>
        <BrowserRouter>
          <CrashBoundary>
            <AppRoutes />
          </CrashBoundary>
          <NativeFirstRun />
          <NativeCrashOffer />
          <NotificationOpen />
          <KeyboardFiles />
          <PhoneChannelSync />
          <ListShortcuts />
          <WidgetFeed />
          <SaveSignIn />
          <NativeLanguage />
          <NativeClock />
          <PushClock />
          <BackgroundCheckPrompt />
        </BrowserRouter>
        {viewAs && <ViewAsBanner view={viewAs} />}
        {!bundled && <UpdatePrompt />}
      </AppProviders>
    </ViewAsContext.Provider>
  );
}
