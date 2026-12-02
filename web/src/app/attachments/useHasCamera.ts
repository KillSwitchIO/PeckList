import { useEffect, useState } from 'react';
import { useShellInfo } from '../native/shell.ts';

/** What this visit last found in a browser, so a task opened again shows the button at once. */
let found: boolean | null = null;

/** For tests: forget what was found. */
export function forgetCamera(): void {
  found = null;
}

async function lookForCamera(): Promise<boolean> {
  const media = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  // No mediaDevices (a page over plain http): no camera can be used, so no button.
  if (!media?.enumerateDevices || !media.getUserMedia) return false;
  try {
    // Listing needs no permission: before one, a camera shows with no name, but it shows.
    return (await media.enumerateDevices()).some((device) => device.kind === 'videoinput');
  } catch {
    return false;
  }
}

/**
 * Whether the camera button shows. In the Android app, whether the phone has a camera (the shell
 * says; an older one that doesn't is taken as yes). In a browser, whether it lists a camera, again
 * when one is plugged in or out. Hidden until known, so it never shows for a camera that isn't.
 */
export function useHasCamera(): boolean {
  const { shell, info } = useShellInfo();
  const [listed, setListed] = useState<boolean>(() => found ?? false);

  useEffect(() => {
    if (shell) return;
    let live = true;
    const look = () =>
      void lookForCamera().then((answer) => {
        found = answer;
        if (live) setListed(answer);
      });
    look();
    const media = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    media?.addEventListener?.('devicechange', look);
    return () => {
      live = false;
      media?.removeEventListener?.('devicechange', look);
    };
  }, [shell]);

  if (shell) return info !== null && info.camera !== false;
  return listed;
}
