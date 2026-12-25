// Whether this is the only tab of the app that is open, so a new version can be switched to
// without taking another tab's page from under it.

const NAME = 'pecklist-open-tab';

/** Marks this tab as open for as long as its page lives. Call once, at the start. */
export function holdTab(locks: LockManager | undefined = navigator.locks): void {
  // Shared, and never let go: the browser frees it when the page goes away.
  void locks?.request(NAME, { mode: 'shared' }, () => new Promise<never>(() => undefined));
}

/**
 * True when no other tab holds the mark. False when the browser cannot say (no Web Locks): then
 * nothing is done quietly, and the person is asked as before.
 */
export async function aloneHere(
  locks: LockManager | undefined = navigator.locks,
): Promise<boolean> {
  if (!locks) return false;
  try {
    const { held = [] } = await locks.query();
    return held.filter((lock) => lock.name === NAME).length <= 1;
  } catch {
    return false;
  }
}
