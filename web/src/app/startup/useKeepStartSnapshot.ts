import { useEffect, useRef } from 'react';
import { COLLECTIONS, type WorkspaceFile } from '../../core/types.ts';
import { useStoreState } from '../store/hooks.ts';
import { useViewAs } from '../store/viewAs.ts';
import {
  clearStartSnapshot,
  forgetStaleStartSnapshot,
  keptSnapshot,
  saveStartSnapshot,
} from './startSnapshot.ts';

/** How long after the shell is up a start counts as settled: every row drawn, the page idle. */
export const SETTLED_AFTER_MS = 2000;
/** How long after a change to the tasks the copy is kept again, once the page shows it. */
export const RESAVE_AFTER_MS = 500;

/** Whether anything in the workspace changed: entities are replaced, never changed in place. */
function changed(before: WorkspaceFile, after: WorkspaceFile): boolean {
  if (before.owner !== after.owner) return true;
  return COLLECTIONS.some((name) => {
    const old: readonly unknown[] = before.entities[name];
    const now: readonly unknown[] = after.entities[name];
    return old !== now && (old.length !== now.length || old.some((each, at) => each !== now[at]));
  });
}

/**
 * Keeps the last-seen first screen for the next start (startSnapshot.ts): once the start has
 * settled, and each time the page is hidden (the phone's app switcher, another tab, closing), when
 * the page shows what the next start of it would. Never in a tab viewing the app as someone else.
 *
 * The copy matches the tasks as they are (QA, 0.18.0-rc.2): any change after it was kept forgets
 * it, and it is kept again a moment later if the page then shows the view it is of. A change made
 * elsewhere (another view, scrolled down) leaves no copy, rather than one that shows a completed
 * task open at the next start.
 */
export function useKeepStartSnapshot() {
  const owner = useStoreState((state) => state.workspace?.owner ?? null);
  const workspace = useStoreState((state) => state.workspace);
  const viewAs = useViewAs();
  const ownerNow = useRef(owner);
  const seen = useRef<WorkspaceFile | null>(null);
  useEffect(() => {
    ownerNow.current = owner;
    // Kept for another workspace than this one (an owner change the store did not see): gone.
    const kept = keptSnapshot();
    if (kept && owner && kept.owner !== owner) clearStartSnapshot();
  }, [owner]);

  useEffect(() => {
    const before = seen.current;
    seen.current = workspace;
    // The first workspace this page has is the one the copy was kept from.
    if (viewAs || !before || !workspace || !changed(before, workspace)) return;
    forgetStaleStartSnapshot();
    const again = setTimeout(() => void saveStartSnapshot(ownerNow.current), RESAVE_AFTER_MS);
    return () => clearTimeout(again);
  }, [workspace, viewAs]);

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
