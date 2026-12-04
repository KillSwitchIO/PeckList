// The parts of the app's frame split off its first load (startup, 2026-12-04).

import { createElement, type ComponentType } from 'react';
import { lazyAgain } from './lazyAgain.tsx';
import { importAgain, loadOnce } from './loadOnce.ts';

/**
 * A part of the frame that the first lists never show (a task's details, the sign-in pages), so it
 * loads on first use, or ahead once the lists are up (FetchAhead), not before them. Inside a
 * Suspense and a LoadBoundary, as a page is; a failure is not kept (lazyAgain, importAgain).
 * Once fetched, it renders at once, with no Suspense in between: a task opened after the lists
 * are up shows its details in the same frame, as before the split. `loaded` is kept before React's
 * own lazy hears of the load, so the render after the wait already shows the part itself, and a
 * part on screen is never put there afresh.
 */
export function lazyPart<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | null = null;
  const preload = loadOnce(() =>
    load().then((component) => {
      loaded = component;
      return { default: component };
    }),
  );
  const Lazy = lazyAgain(preload);
  function Part(props: P) {
    return createElement(loaded ?? Lazy, props);
  }
  return Object.assign(Part, { preload });
}

export const TaskDetail = lazyPart(() =>
  importAgain(() => import('./tasks/TaskDetail.tsx')).then((m) => m.TaskDetail),
);
export const EasterEggs = lazyPart(() =>
  importAgain(() => import('./fun/EasterEggs.tsx')).then((m) => m.EasterEggs),
);
export const TimelineView = lazyPart(() =>
  importAgain(() => import('./lists/TimelineView.tsx')).then((m) => m.TimelineView),
);
export const AuthPages = lazyPart(() =>
  importAgain(() => import('./sync/AuthPages.tsx')).then((m) => m.AuthPages),
);
export const PasskeyEnroll = lazyPart(() =>
  importAgain(() => import('./sync/AuthPages.tsx')).then((m) => m.PasskeyEnroll),
);

/** Fetch every part of the frame that loads on first use (once the lists are up; tests, first). */
export function preloadParts(): Promise<unknown> {
  return Promise.all(
    [TaskDetail, EasterEggs, TimelineView, AuthPages, PasskeyEnroll].map((part) => part.preload()),
  );
}
