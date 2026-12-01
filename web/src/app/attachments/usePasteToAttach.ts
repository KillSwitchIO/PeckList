import { useEffect, useRef, type RefObject } from 'react';
import { filesToAttach, inTextField } from './pastedFiles.ts';

/**
 * Pasting files while a task's details are open attaches them (Ben, 2026-12-01), through `add`
 * (useAttachFiles: permission, size limit, local copy, sync). A paste counts when it lands in the
 * details (`section`), or on the page with nothing focused (after a click on the details' blank
 * space); never one in another pane, such as the quick-add bar. Text boxes keep their text paste
 * (filesToAttach). On a task the person can't attach to, nothing changes.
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
      const files = filesToAttach(event.clipboardData, inTextField(target), new Date());
      if (files.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      void latest.current.add(files);
    };
    document.addEventListener('paste', paste, true);
    return () => document.removeEventListener('paste', paste, true);
  }, [section]);
}
