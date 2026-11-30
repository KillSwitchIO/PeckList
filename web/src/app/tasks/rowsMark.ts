import { useLayoutEffect } from 'react';

/**
 * Left in the page's performance timeline once the first task rows are on the page (PL-149 round
 * 2): the e2e check times a start by it, and it reads the same on a phone's WebView.
 */
export const ROWS_MARK = 'pecklist:rows';

let marked = false;

/** Marks the first time any row is put on the page; later rows do nothing. */
export function useRowsMark() {
  // A layout effect runs once the whole list's rows are in the page, before it paints.
  useLayoutEffect(() => {
    if (marked) return;
    marked = true;
    performance.mark(ROWS_MARK);
  }, []);
}
