import { useEffect, useState } from 'react';
import type { User } from '../../core/types.ts';
import type { Account } from '../../ports/sync.ts';
import { useStoreState } from '../store/hooks.ts';
import { forgetReminderNote } from '../support/reminderNote.ts';
import { useViewAs } from '../store/viewAs.ts';
import { useSyncState } from './syncContext.ts';

/**
 * The account signed in on this browser (its id and how it signs in), noted while signed in and
 * gone at a sign-out. A start reads it at its first frame, before the server answers; the sync
 * engine's own record is in IndexedDB, which answers a few frames after the rows are drawn.
 */
const LAST_ACCOUNT = 'pecklist.lastAccount';

interface Noted {
  id: string;
  authMode: Account['authMode'];
}

function noted(): Noted | null {
  try {
    const text = localStorage.getItem(LAST_ACCOUNT);
    const value = text ? (JSON.parse(text) as Partial<Noted>) : null;
    return value &&
      typeof value.id === 'string' &&
      (value.authMode === 'local' || value.authMode === 'none')
      ? { id: value.id, authMode: value.authMode }
      : null;
  } catch {
    return null;
  }
}

/** Notes who is signed in here for the next start (useStartingAccount). In SyncProvider. */
export function useRememberAccount(): void {
  const phase = useSyncState((state) => state.phase);
  const id = useSyncState((state) => state.account?.id ?? null);
  const authMode = useSyncState((state) => state.account?.authMode ?? null);
  // A tab viewing the app as someone else shares this storage: never theirs.
  const viewAs = useViewAs();
  useEffect(() => {
    if (viewAs) return;
    try {
      if (phase === 'ready' && id && authMode) {
        localStorage.setItem(LAST_ACCOUNT, JSON.stringify({ id, authMode }));
      } else if (phase === 'signed-out' || phase === 'standalone') {
        localStorage.removeItem(LAST_ACCOUNT);
        // Whose workspace the reminder showed for: no one's id stays on a shared device (Security N1).
        forgetReminderNote();
      }
    } catch {
      // No storage: the top bar waits for the server's answer, as before.
    }
  }, [phase, id, authMode, viewAs]);
}

/**
 * The noted account while the server hasn't said who this is, when this workspace is theirs: a
 * start asking it (phase checking), or an offline start, which works on as `ready` with no account.
 */
function useStarting(): Noted | null {
  const unknown = useSyncState(
    (state) => state.phase === 'checking' || (state.phase === 'ready' && state.account === null),
  );
  const [last] = useState(noted);
  const owner = useStoreState((state) => state.workspace?.owner ?? null);
  return unknown && last && owner === last.id ? last : null;
}

/**
 * Until the server says who is signed in (a start asking it, or offline), the account last signed
 * in on this browser, when this workspace is theirs (a server account's workspace is owned by it).
 * The top bar draws their picture and the sync cloud from it at the first frame, as the
 * last-seen screen showed them, so nothing changes or moves when the live screen takes its place
 * (QA, 0.18.0-rc.2). Undefined once the server answers, and for a workspace kept on this device.
 * The cloud's place is only while the start asks (SyncButton): offline has its own cloud.
 */
export function useStartingAccount(): User | undefined {
  const starting = useStarting();
  return useStoreState((state) =>
    starting ? state.workspace?.entities.users.find((user) => user.id === starting.id) : undefined,
  );
}

/**
 * How the account signs in, from the first frame: the server's answer once it is in, and until
 * then what was noted here (useStartingAccount). Undefined with no account.
 */
export function useAuthMode(): Account['authMode'] | undefined {
  const answered = useSyncState((state) =>
    state.phase === 'ready' ? state.account?.authMode : undefined,
  );
  // Offline (ready, no account) as well as while asked: from the note.
  const starting = useStarting();
  return answered ?? starting?.authMode;
}
