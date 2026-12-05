import { useLayoutEffect } from 'react';
import { dropStartSnapshot, noteRowsDrawn } from '../startup/startSnapshot.ts';

/**
 * Left in the page's performance timeline once the first task rows are on the page (PL-149 round
 * 2): the e2e check times a start by it, and it reads the same on a phone's WebView.
 */
export const ROWS_MARK = 'pecklist:rows';

let marked = false;

/**
 * Marks the first time any row is put on the page; later rows only tell the start copy that rows
 * are drawn (noteRowsDrawn). The last-seen screen shown meanwhile goes (startSnapshot.ts): the
 * paint after this has the live rows in its place.
 */
export function useRowsMark() {
  // A layout effect runs once the whole list's rows are in the page, before it paints.
  useLayoutEffect(() => {
    noteRowsDrawn();
    if (marked) return;
    marked = true;
    dropStartSnapshot();
    performance.mark(ROWS_MARK);
  }, []);
}
