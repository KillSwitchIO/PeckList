/**
 * Keeps `aria-modal` on the top sheet or dialog only.
 *
 * Every MUI drawer and dialog says `aria-modal="true"`, and when one opens over another (the date
 * picker over a task's details on a phone) MUI hides the lower one with `aria-hidden`. Android's
 * WebView cuts the accessibility tree down to a modal dialog, and the one on Android 17 picks the
 * lower, hidden one: TalkBack and UiAutomator then find nothing on the page at all (the Appium run
 * on the API 37 image, 2026-12-28). A dialog that is hidden behind another is not the modal one,
 * so it says so until it is on top again.
 */
export function keepOneModal(body: HTMLElement = document.body): () => void {
  const sync = () => {
    for (const dialog of body.querySelectorAll('[aria-modal]')) {
      const want = dialog.closest('[aria-hidden="true"]') ? 'false' : 'true';
      if (dialog.getAttribute('aria-modal') !== want) dialog.setAttribute('aria-modal', want);
    }
  };
  // MUI hides and shows a lower modal by its aria-hidden; one opening or closing is a child of the
  // body coming or going (they are portaled there).
  const hidden = new MutationObserver(sync);
  hidden.observe(body, { attributes: true, attributeFilter: ['aria-hidden'], subtree: true });
  const portals = new MutationObserver(sync);
  portals.observe(body, { childList: true });
  sync();
  return () => {
    hidden.disconnect();
    portals.disconnect();
  };
}
