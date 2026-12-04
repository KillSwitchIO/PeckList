import { useEffect } from 'react';
import { preloadEditor } from './editor/preloadEditor.ts';
import { preloadPages } from './lazyPages.ts';
import { preloadParts } from './lazyParts.ts';
import { loadSymbolCatalog } from './lists/listSymbols.ts';
import { preloadQuickAddParser } from './tasks/quickAddParser.ts';

type Load = () => Promise<unknown>;

/**
 * What loads on first use, fetched ahead (R-FB-94): the pages and the parts of the frame split off
 * the first load (a task's details among them), the notes editor (so the first task opened is quick too), the list symbols, and quick add's date parser
 * (so it reads dates offline on a page without a service worker).
 */
const FETCH_AHEAD: readonly Load[] = [
  preloadEditor,
  preloadPages,
  preloadParts,
  loadSymbolCatalog,
  preloadQuickAddParser,
];

/**
 * Fetches what loads on first use once the page is idle. It sits inside the app's providers, so it
 * starts only once the workspace is open and the lists are rendering (StatusGate): started with the
 * page, its twenty chunks (the notes editor's half megabyte among them) were fetched and run while
 * the start still waited for the store, on a phone right alongside it. Only ahead of time: what
 * fails here is fetched again when it is wanted.
 */
export function FetchAhead({ loads = FETCH_AHEAD }: { loads?: readonly Load[] }) {
  useEffect(() => {
    const run = () => {
      for (const load of loads) load().catch(() => undefined);
    };
    if (typeof requestIdleCallback === 'function') {
      const idle = requestIdleCallback(run, { timeout: 5000 });
      return () => cancelIdleCallback(idle);
    }
    const timer = setTimeout(run, 2000);
    return () => clearTimeout(timer);
  }, [loads]);
  return null;
}
