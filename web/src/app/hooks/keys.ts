import type { KeyboardEvent } from 'react';

const isShiftEnter = (event: KeyboardEvent) => isEnter(event) && event.shiftKey;

/**
 * Return pressed to act, not to pick a word: while an input method is composing (Japanese,
 * Chinese, Korean), Return confirms the word being written, and must not also add the task or
 * send the half-written text. Safari reports that Return after the composition has ended, with
 * key code 229, which is what the second check is for.
 */
export function isEnter(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229;
}

/** Shift+Return confirms a dialog's form (like its OK button). */
export function submitOnShiftEnter(event: KeyboardEvent<HTMLFormElement>) {
  if (!isShiftEnter(event)) return;
  event.preventDefault();
  event.currentTarget.requestSubmit();
}

/** Shift+Return runs `action` (a picker's OK). */
export function onShiftEnter(action: () => void) {
  return (event: KeyboardEvent) => {
    if (!isShiftEnter(event)) return;
    event.preventDefault();
    action();
  };
}

/** Whether the user is typing: a text field, an editor, or a select has focus. */
export function typing(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  return (
    active.isContentEditable ||
    // (jsdom and some embedded views lack isContentEditable)
    active.closest('[contenteditable]:not([contenteditable="false"])') !== null ||
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement
  );
}

/** Whether a dialog, menu, popover or sheet is open (they handle Escape themselves). */
export function popupOpen(): boolean {
  return document.querySelector('.MuiModal-root:not(.MuiModal-hidden)') !== null;
}
