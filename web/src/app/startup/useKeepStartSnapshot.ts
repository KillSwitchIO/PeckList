import { useEffect, useRef } from 'react';
import { useStoreState } from '../store/hooks.ts';
import { useViewAs } from '../store/viewAs.ts';
import { clearStartSnapshot, keptSnapshot, saveStartSnapshot } from './startSnapshot.ts';

/** How long after the shell is up a start counts as settled: every row drawn, the page idle. */
export const SETTLED_AFTER_MS = 2000;

/**
 * Keeps the last-seen first screen for the next start (startSnapshot.ts): once the start has
 * settled, and each time the page is hidden (the phone's app switcher, another tab, closing), when
 * the page shows what the next start of it would. Never in a tab viewing the app as someone else.
 */
export function useKeepStartSnapshot() {
  const owner = useStoreState((state) => state.workspace?.owner ?? null);
  const viewAs = useViewAs();
  const ownerNow = useRef(owner);
  useEffect(() => {
    ownerNow.current = owner;
    // Kept for another workspace than this one (an owner change the store did not see): gone.
    const kept = keptSnapshot();
    if (kept && owner && kept.owner !== owner) clearStartSnapshot();
  }, [owner]);

  useEffect(() => {
    if (viewAs) return;
    const keep = () => void saveStartSnapshot(ownerNow.current);
    let idle: number | null = null;
    const settled = setTimeout(() => {
      if (typeof window.requestIdleCallback === 'function') {
        idle = window.requestIdleCallback(keep, { timeout: SETTLED_AFTER_MS });
      } else keep();
    }, SETTLED_AFTER_MS);
    const onHidden = () => {
      if (document.visibilityState === 'hidden') keep();
    };
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      clearTimeout(settled);
      if (idle !== null) window.cancelIdleCallback(idle);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [viewAs]);
}
