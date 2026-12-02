import { useEffect } from 'react';
import { pasteFile } from './pasteFile.ts';
import { nativeShell } from './shell.ts';

/**
 * A picture the Android app's keyboard inserts (Ben, 2026-12-02: "pecklist does not support image
 * pasting here") pastes where it was inserted, so it attaches like any pasted picture.
 */
export function KeyboardFiles() {
  useEffect(() => nativeShell()?.onKeyboardFile?.((file) => void pasteFile(file)), []);
  return null;
}
