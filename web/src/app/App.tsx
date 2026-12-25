import { useState } from 'react';
import { BrowserRouter } from 'react-router';
import { BackgroundCheckPrompt } from './native/BackgroundCheck.tsx';
import { NativeFirstRun } from './native/FirstRun.tsx';
import { NotificationOpen } from './native/NotificationOpen.tsx';
import { KeyboardFiles } from './native/KeyboardFiles.tsx';
import { ListShortcuts } from './native/listShortcuts.ts';
import { PhoneChannelSync } from './native/phoneChannels.ts';
import { NativeLanguage } from './native/nativeLanguage.ts';
import { NativeClock } from './native/nativeClock.ts';
import { NativeTheme } from './native/nativeTheme.ts';
import { PushClock } from './reminders/PushClock.tsx';
import { SaveSignIn } from './native/saveSignIn.ts';
import { WidgetFeed } from './native/widgetFeed.ts';
import { installBackHandler } from './native/back.ts';
import { forgetServiceWorker, isBundledApp, nativeShell } from './native/shell.ts';
import { AppProviders } from './providers.tsx';
import { UpdateFrame, UpdatePrompt } from './pwa/UpdatePrompt.tsx';
import { AppRoutes } from './routes.tsx';
import { FetchAhead } from './FetchAhead.tsx';
import { CrashBoundary, NativeCrashOffer } from './telemetry/CrashBoundary.tsx';
import { browserApp } from './store/browserStore.ts';
import { ViewAsContext } from './store/viewAs.ts';
import { ViewAsBanner } from './sync/ViewAsBanner.tsx';

const bundled = isBundledApp();
if (bundled) forgetServiceWorker();
if (nativeShell()) installBackHandler();

export function App() {
  const [{ store, sync, viewAs }] = useState(browserApp);
  return (
    <ViewAsContext.Provider value={viewAs}>
      <AppProviders store={store} sync={sync} {...(bundled ? {} : { frame: UpdateFrame })}>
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
          <NativeTheme />
          <PushClock />
          <BackgroundCheckPrompt />
          {/* Inside the providers: only once the workspace is open (FetchAhead). */}
          <FetchAhead />
        </BrowserRouter>
        {viewAs && <ViewAsBanner view={viewAs} />}
        {!bundled && <UpdatePrompt />}
      </AppProviders>
    </ViewAsContext.Provider>
  );
}
