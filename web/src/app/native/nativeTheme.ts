import { useEffect, useState } from 'react';
import { useStoreState } from '../store/hooks.ts';
import { nativeShell } from './shell.ts';

/** The shell api that draws its own screens in the light or dark picked in Settings. */
export const THEME_API = 20;

/**
 * Hands light, dark or the phone's own (Settings > Appearance, settings.themeMode, synced) to the
 * Android shell (shell api 20), for what Android draws before the page can: the launch screen, the
 * window and the WebView behind the page. Without it they followed the phone, so the app set to
 * dark on a light phone started on a white screen that turned dark as the page painted (Ben,
 * 0.18.0-rc.4), and the other way round. The shell ignores a mode it already has.
 */
export function NativeTheme() {
  const loaded = useStoreState((state) => state.workspace !== null);
  const mode = useStoreState(
    (state) => state.workspace?.entities.settings[0]?.themeMode ?? 'system',
  );
  const [api, setApi] = useState(0);

  useEffect(() => {
    const shell = nativeShell();
    if (!shell) return;
    let live = true;
    shell.info().then(
      (info) => live && setApi(info.api),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const shell = nativeShell();
    // Not before the tasks load: the mode is not known yet, and the phone's own would undo it.
    if (!loaded || !shell?.setTheme || api < THEME_API) return;
    shell.setTheme(mode).catch(() => undefined);
  }, [loaded, mode, api]);

  return null;
}
