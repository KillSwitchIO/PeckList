import { Button, Snackbar } from '@mui/material';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { pageStatus } from '../../core/versions.ts';
import { t } from '../i18n/i18n.ts';
import { useStoreState, useWorkspaceStore } from '../store/hooks.ts';
import { useSyncState } from '../sync/syncContext.ts';
import { aloneHere, holdTab } from './otherTabs.ts';

/** How often an open app asks for a new version (a PWA left open for days never reloads). */
const CHECK_EVERY_MS = 60 * 60 * 1000;
/** Coming back to the app, or back online, asks too, but not more often than this. */
const CHECK_GAP_MS = 5 * 60 * 1000;
/** A new version found waiting this soon after the page started is switched to without asking. */
const COLD_START_MS = 10 * 1000;
/** And so is one that is waiting once the app has been out of sight for this long. */
const QUIET_AFTER_HIDDEN_MS = 60 * 1000;

/** Text being written that a reload would lose. */
function writing(): boolean {
  const at = document.activeElement;
  if (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) return at.value !== '';
  return at instanceof HTMLElement && at.isContentEditable;
}

/**
 * Offers the new version when the service worker has one. Also the path for "Update app" on newer
 * data files, and for a server that moved to newer data than this app knows: then syncing has
 * stopped, so it says so plainly, looks for the new version at once, and reloads into it.
 *
 * It sits outside the part of the app that waits for the workspace and for signing in: a page that
 * cannot open its data because the app is too old is the page that most needs the new one, and
 * used to be the one that never looked (2026-12-24 review).
 *
 * Asking is the fallback. A new version is switched to without asking when nothing can be lost by
 * it: found waiting as the page starts, or after the app has been out of sight for a minute with
 * everything saved and nothing being written, and in both cases only when no other tab is open.
 *
 * The prompt itself is drawn by `UpdatePrompt` where the app puts it (in the person's colors), and
 * by this frame when the app is not showing: the sign-in pages, a workspace that will not open.
 */
export function UpdateFrame({ children }: { children: ReactNode }) {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, found) {
      if (found) setRegistration(found);
    },
  });
  const tooOld = useSyncState((state) => state.status === 'app-update');
  const server = useSyncState((state) => state.server?.version ?? null);
  // The data on this device was written by a newer app: nothing opens until this one is updated.
  const dataAhead = useStoreState((state) => state.status === 'needs-app-update');
  const store = useWorkspaceStore();
  const [laterTooOld, setLaterTooOld] = useState(false);
  const otherBuild = server !== null && pageStatus(__APP_VERSION__, server) === 'different';

  useEffect(() => holdTab(), []);

  useEffect(() => {
    if (!registration) return;
    let last = Date.now();
    const look = () => {
      last = Date.now();
      void registration.update().catch(() => undefined);
    };
    const timer = setInterval(look, CHECK_EVERY_MS);
    // A page that was asleep (a phone's PWA, a laptop's lid) ran no timer: ask on the way back.
    const back = () => {
      if (document.visibilityState === 'hidden' || Date.now() - last < CHECK_GAP_MS) return;
      look();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('online', back);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('online', back);
    };
  }, [registration]);

  // The server is ahead, or runs another build than this page: fetch the new version now rather
  // than at the next hourly check.
  useEffect(() => {
    if (tooOld || dataAhead || otherBuild) void registration?.update().catch(() => undefined);
  }, [tooOld, dataAhead, otherBuild, registration]);

  // Switching without asking, where nothing can be lost by it.
  useEffect(() => {
    if (!needRefresh) return;
    let going = false;
    const go = () => {
      if (going) return;
      going = true;
      void updateServiceWorker(true);
    };
    // Nothing works until the update: no reason to wait, or to ask.
    if (dataAhead) {
      go();
      return;
    }
    const quietly = async () => {
      if (writing() || !(await aloneHere())) return;
      try {
        await store.getState().flush();
      } catch {
        return; // Something is not saved: the reload waits for the person.
      }
      go();
    };
    if (performance.now() < COLD_START_MS) void quietly();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = () => {
      clearTimeout(timer);
      if (document.visibilityState !== 'hidden') return;
      timer = setTimeout(() => {
        if (document.visibilityState === 'hidden') void quietly();
      }, QUIET_AFTER_HIDDEN_MS);
    };
    seen();
    document.addEventListener('visibilitychange', seen);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [needRefresh, dataAhead, store, updateServiceWorker]);

  const close = () => {
    setNeedRefresh(false);
    setOfflineReady(false);
    if (tooOld) setLaterTooOld(true);
  };
  const behind = tooOld && !laterTooOld;
  const update = () => {
    // No new service worker to switch to (not installed yet, or none): a plain reload fetches it.
    if (needRefresh) void updateServiceWorker(true);
    else window.location.reload();
  };

  const [placed, setPlaced] = useState(0);
  const place = useCallback(() => {
    setPlaced((count) => count + 1);
    return () => setPlaced((count) => count - 1);
  }, []);

  const prompt = (
    <Snackbar
      open={needRefresh || offlineReady || behind}
      onClose={(_, reason) => {
        // Syncing has stopped: a stray tap elsewhere should not hide that.
        if (behind && reason === 'clickaway') return;
        close();
      }}
      message={
        behind
          ? t('sync.appUpdate')
          : needRefresh
            ? t('pwa.updateAvailable')
            : t('pwa.offlineReady')
      }
      action={
        needRefresh || behind ? (
          <>
            {behind && (
              <Button size="small" color="inherit" onClick={close}>
                {t('pwa.later')}
              </Button>
            )}
            <Button color="primary" variant="contained" size="small" onClick={update}>
              {t('pwa.reload')}
            </Button>
          </>
        ) : (
          <Button size="small" onClick={close}>
            {t('common.dismiss')}
          </Button>
        )
      }
    />
  );
  return (
    <UpdateContext.Provider value={{ prompt, place }}>
      {children}
      {placed === 0 && prompt}
    </UpdateContext.Provider>
  );
}

const UpdateContext = createContext<{ prompt: ReactElement; place: () => () => void } | null>(null);

/** Where the app shows the update prompt. Nothing without an `UpdateFrame` around it. */
export function UpdatePrompt() {
  const frame = useContext(UpdateContext);
  const place = frame?.place;
  useLayoutEffect(() => place?.(), [place]);
  return frame?.prompt ?? null;
}
