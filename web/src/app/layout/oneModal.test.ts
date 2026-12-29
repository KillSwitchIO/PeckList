// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { keepOneModal } from './oneModal.ts';

/** A portaled MUI modal: a root the modal manager hides, and the dialog inside it. */
function modal(): { root: HTMLElement; dialog: HTMLElement } {
  const root = document.createElement('div');
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  root.append(dialog);
  document.body.append(root);
  return { root, dialog };
}

/** Mutation observers answer after the current task. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  document.body.replaceChildren();
});

describe('one modal at a time', () => {
  it('a dialog hidden behind another stops saying it is the modal one, until it is on top again', async () => {
    stop = keepOneModal();
    const details = modal();
    await settled();
    expect(details.dialog.getAttribute('aria-modal')).toBe('true');

    // The date picker opens over it: MUI hides the lower modal's root.
    const picker = modal();
    details.root.setAttribute('aria-hidden', 'true');
    await settled();
    expect(details.dialog.getAttribute('aria-modal')).toBe('false');
    expect(picker.dialog.getAttribute('aria-modal')).toBe('true');

    picker.root.remove();
    details.root.removeAttribute('aria-hidden');
    await settled();
    expect(details.dialog.getAttribute('aria-modal')).toBe('true');
  });

  it('leaves everything alone once stopped', async () => {
    keepOneModal()();
    const details = modal();
    details.root.setAttribute('aria-hidden', 'true');
    await settled();
    expect(details.dialog.getAttribute('aria-modal')).toBe('true');
  });
});
