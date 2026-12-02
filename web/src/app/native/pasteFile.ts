/**
 * Pastes `file` where the focus is, as a paste from the clipboard would: the task's details, the
 * full notes editor and the quick-add bar each take it as they take a pasted picture, and a field
 * that takes no files leaves it (nothing is typed). True when a field took it.
 */
export function pasteFile(
  file: File,
  target: Element = document.activeElement ?? document.body,
): boolean {
  const clipboardData = {
    files: [file],
    items: [],
    types: ['Files'],
    getData: () => '',
  };
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: clipboardData });
  return !target.dispatchEvent(event);
}
