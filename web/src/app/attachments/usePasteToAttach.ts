import { useEffect, useRef, type RefObject } from 'react';
import { filesToAttach, inTextField } from './pastedFiles.ts';

/**
 * The files a paste attaches (filesToAttach), handed to `add` and the paste stopped there; none,
 * and the paste goes on as before (text above all). For a paste handler of any kind.
 */
export function takePastedFiles(
  event: Pick<ClipboardEvent, 'clipboardData' | 'target' | 'preventDefault' | 'stopPropagation'>,
  add: (files: File[]) => unknown,
): boolean {
  const files = filesToAttach(event.clipboardData, inTextField(event.target), new Date());
  if (files.length === 0) return false;
  event.preventDefault();
  event.stopPropagation();
  void add(files);
  return true;
}

/**
 * Pasting files while a task's details are open attaches them (Ben, 2026-12-01), through `add`
 * (useAttachFiles: permission, size limit, local copy, sync). A paste counts when it lands in the
 * details (`section`), or on the page with nothing focused (after a click on the details' blank
 * space); never one in another pane, such as the quick-add bar (which holds its own). Text boxes
 * keep their text paste (filesToAttach). On a task the person can't attach to, nothing changes.
 */
export function usePasteToAttach(
  section: RefObject<HTMLElement | null>,
  add: (files: File[]) => Promise<void>,
  allowed: boolean,
) {
  const latest = useRef({ add, allowed });
  useEffect(() => {
    latest.current = { add, allowed };
  });
  useEffect(() => {
    // Before the field's own handling (capture): the notes editor takes a browser's "Copy image"
    // (an <img> in HTML, no plain text), inserts nothing and still stops the paste (Dev 1). A paste
    // that attaches goes no further; any other, text above all, goes on as before.
    const paste = (event: ClipboardEvent) => {
      if (!latest.current.allowed) return;
      const target = event.target;
      const here =
        (target instanceof Node && section.current?.contains(target)) ||
        target === document.body ||
        target === document.documentElement;
      if (!here) return;
      takePastedFiles(event, latest.current.add);
    };
    document.addEventListener('paste', paste, true);
    return () => document.removeEventListener('paste', paste, true);
  }, [section]);
}
