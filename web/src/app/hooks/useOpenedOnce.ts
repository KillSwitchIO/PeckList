import { useState } from 'react';

/**
 * Whether a popup has been open at least once. A list's rows each own a few closed popups (the
 * date sheet, the task menu), and mounting them closed was most of a row's cost on a start
 * (PL-149 round 2): render one from its first open and keep it after, so it still animates shut.
 */
export function useOpenedOnce(open: boolean): boolean {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened || open;
}
