import { useLayoutEffect } from 'react';
import { dropStartSnapshot } from './startSnapshot.ts';

/**
 * How long an empty view waits before it takes the last-seen screen away: in the Android app a
 * view can be on the page a moment before its tasks are, and its rows then take over at once.
 */
export const EMPTY_VIEW_WAIT_MS = 300;

/**
 * The live screen is what shows from now on (or after `wait` ms): the last-seen screen goes. For
 * screens with no task rows, which the rows mark covers: an empty view, a problem opening the
 * workspace, the sign-in pages.
 */
export function useDropStartSnapshot(wait = 0) {
  useLayoutEffect(() => {
    if (wait === 0) {
      dropStartSnapshot();
      return;
    }
    const timer = setTimeout(dropStartSnapshot, wait);
    return () => clearTimeout(timer);
  }, [wait]);
}
