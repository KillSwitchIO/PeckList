// Where a start with no page in the address opens (the app's root address).

/** The page the app opens on when the address names none. */
export const START_PATH = '/today';

/**
 * Puts the start page in the address before the first render, when the address is the bare root.
 * The root's own route sends the page on to Today too, but only once the app has rendered, and the
 * router makes that move a transition, which React renders in slices around other work: the whole
 * app twice, the second time slowly (about 0.7 s on a phone's start, every time, as the Android app
 * opens its server at the root). Search and hash stay as they were.
 */
export function startOnToday(
  location: Pick<Location, 'pathname' | 'search' | 'hash'> = window.location,
  history: Pick<History, 'state' | 'replaceState'> = window.history,
): void {
  if (location.pathname !== '/') return;
  history.replaceState(history.state, '', START_PATH + location.search + location.hash);
}
