import { useTheme } from '@mui/material';
import { useEffect, useState, type CSSProperties } from 'react';
import { t } from '../i18n/i18n.ts';
import { BIRD_MARK_SVG } from './bootScreen.ts';

/**
 * How long the page may have been open before a wait shows a spinner (PL-149). The workspace is
 * on the device, so an ordinary start opens it well within this and shows only PeckList's bird
 * until the lists are there, never a spinner that flashes. Later waits (a page split off the first
 * load) are past it and show the spinner at once, as before. The page's own start-up screen waits
 * the same second (bootScreen.ts).
 */
export const SPINNER_AFTER_MS = 1_000;

/** Left in the page's performance timeline when the spinner shows, for the e2e check. */
export const SPINNER_MARK = 'pecklist:spinner';

/** One turn of the ring, as bootScreen.ts turns it. */
const TURN_MS = 900;

/**
 * The whole page waiting, before there is anything of the app to wait inside: the start-up
 * screen the page opened with (bootScreen.ts, whose styles are in the page), so taking over from
 * it changes nothing on screen. Its colors come from the theme, so a later wait (a page split off
 * the first load) is in the person's own palette, light or dark.
 */
export function LoadingScreen({ label = t('status.waiting') }: { label?: string }) {
  const theme = useTheme();
  const [shown, setShown] = useState(() => performance.now() >= SPINNER_AFTER_MS);
  // Past the limit already as it opens: the ring is there at once, not faded in again.
  const [atOnce] = useState(shown);
  // Where in its turn the page's own ring is now (it started as the page opened).
  const [turnedMs] = useState(() => Math.round(performance.now() % TURN_MS));
  useEffect(() => {
    if (shown) {
      performance.mark(SPINNER_MARK);
      return;
    }
    const timer = setTimeout(() => setShown(true), SPINNER_AFTER_MS - performance.now());
    return () => clearTimeout(timer);
  }, [shown]);
  // MUI's own theme (a test without the app's) has no palette of ours.
  const ours = (theme as { pecklist?: { accentContainer: string } }).pecklist;
  const colors = {
    '--pl-boot-bg': theme.palette.background.default,
    '--pl-boot-track': ours?.accentContainer ?? theme.palette.action.selected,
    '--pl-boot-arc': theme.palette.primary.main,
  } as CSSProperties;
  return (
    <div className="pl-boot" aria-busy="true" style={colors}>
      <div className="pl-boot-mark">
        <span style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: BIRD_MARK_SVG }} />
        {shown && (
          <div
            className="pl-boot-spin"
            role="progressbar"
            aria-label={label}
            {...(atOnce ? { 'data-now': '' } : {})}
            // Faded in now, not a second from now; or, there at once, turning on from where the
            // page's own ring is (it started as the page opened).
            style={{
              animationDelay: atOnce ? `-${turnedMs}ms` : '0s',
            }}
          />
        )}
      </div>
    </div>
  );
}
