// Files pasted into the quick-add bar (Ben, 2026-12-02: "why not it likely should"): held beside
// the words until the task is made, then attached to it; dropped if the quick add is let go.
import { useEffect, useRef, useState } from 'react';
import { addAttachment, canAttach } from '../../core/attachments.ts';
import { getEntity } from '../../core/collections.ts';
import type { OpContext } from '../../core/ops.ts';
import type { Id, WorkspaceFile } from '../../core/types.ts';
import { t } from '../i18n/i18n.ts';
import { useWorkspaceStore } from '../store/hooks.ts';
import { useSyncState } from '../sync/syncContext.ts';
import { hashFile, thumbnailOf } from './fileStore.ts';
import { DEFAULT_MAX_MB } from './useAttachFiles.tsx';

export interface PendingFile {
  name: string;
  size: number;
  mime: string;
  sha256: string;
  /** A small copy of a picture for the tile; null for a file or a picture that gets none. */
  thumbnail: string | null;
}

export interface PendingFiles {
  files: readonly PendingFile[];
  /** What went wrong with the last paste (too large), or null. */
  problem: string | null;
  /** Holds `files`: kept on this device at once, so the sync can send them with the task. */
  hold: (files: File[]) => Promise<void>;
  /** Pasted files still being read; `ready` settles once they are held. */
  reading: () => boolean;
  ready: () => Promise<void>;
  /** Records the held files on a task just made (inside the same apply), or leaves `ws` as it is. */
  attachTo: (ctx: OpContext, ws: WorkspaceFile, taskId: Id, me: Id) => WorkspaceFile;
  /** The held files went on a task (attachTo recorded them): let go of them, keeping their bytes. */
  taken: () => void;
  /** Lets go of the held files and of their bytes no task uses. */
  drop: () => void;
}

/** The held files of a quick-add bar (AddTaskInput). */
export function usePendingFiles(): PendingFiles {
  const store = useWorkspaceStore();
  const blobs = useSyncState((state) => state.blobs);
  const maxMb = useSyncState((state) => state.server?.attachmentMaxMb ?? DEFAULT_MAX_MB);
  // The held files as of now (what a task made now gets), shown through `files`.
  const held = useRef<readonly PendingFile[]>([]);
  const [files, setFiles] = useState<readonly PendingFile[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const inFlight = useRef({ count: 0, done: Promise.resolve() });
  // A paste still being read when the files are let go: it is let go too, once read.
  const generation = useRef(0);
  // Whether the last attachTo recorded the held files: only then are they taken.
  const attached = useRef(false);
  const latestBlobs = useRef(blobs);
  useEffect(() => {
    latestBlobs.current = blobs;
  });

  const show = (next: readonly PendingFile[]) => {
    held.current = next;
    setFiles(next);
  };

  const release = (gone: readonly PendingFile[], keepBytes: boolean) => {
    for (const file of gone) if (file.thumbnail) URL.revokeObjectURL(file.thumbnail);
    if (keepBytes) return;
    const used = new Set(store.getState().workspace?.entities.attachments.map((a) => a.sha256));
    for (const file of gone) {
      if (!used.has(file.sha256)) void latestBlobs.current.delete(file.sha256);
    }
  };

  // Leaving the page (or the bar going away) lets go of what it held.
  useEffect(
    () => () => {
      generation.current += 1;
      release(held.current, false);
      held.current = [];
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on unmount
    [],
  );

  const read = async (pasted: File[]) => {
    const started = generation.current;
    const tooLarge: string[] = [];
    const kept: PendingFile[] = [];
    for (const file of pasted) {
      if (file.size > maxMb * 1024 * 1024) {
        tooLarge.push(file.name);
        continue;
      }
      const sha256 = await hashFile(file);
      // The same file pasted again is held once (Dev 1).
      if ([...held.current, ...kept].some((each) => each.sha256 === sha256)) continue;
      await blobs.put(sha256, file);
      const small = await thumbnailOf(file).catch(() => null);
      kept.push({
        name: file.name,
        size: file.size,
        mime: file.type,
        sha256,
        thumbnail: small ? URL.createObjectURL(small) : null,
      });
    }
    if (generation.current !== started) {
      release(kept, false);
      return;
    }
    show([...held.current, ...kept]);
    setProblem(
      tooLarge.length === 0
        ? null
        : t('files.tooLarge', { names: tooLarge.join(', '), max: maxMb }),
    );
  };

  const hold = (pasted: File[]) => {
    const flight = inFlight.current;
    flight.count += 1;
    // A file that can't be read (the device's storage refusing it) is left out, never thrown.
    const done = flight.done
      .then(() => read(pasted))
      .catch(() => undefined)
      .finally(() => {
        flight.count -= 1;
      });
    flight.done = done;
    return done;
  };

  const attachTo = (ctx: OpContext, ws: WorkspaceFile, taskId: Id, me: Id) => {
    attached.current = false;
    const task = getEntity(ws, 'tasks', taskId);
    // A task the person may not attach to: the files stay held for one they may.
    if (!task || !canAttach(ws, me, task)) return ws;
    attached.current = true;
    let next = ws;
    for (const { name, size, mime, sha256 } of held.current) {
      next = addAttachment(ctx, next, { taskId, name, size, mime, sha256 }).workspace;
    }
    return next;
  };

  const taken = () => {
    if (!attached.current) return;
    attached.current = false;
    if (held.current.length === 0 && problem === null) return;
    release(held.current, true);
    show([]);
    setProblem(null);
  };

  const drop = () => {
    generation.current += 1;
    if (held.current.length === 0 && problem === null) return;
    release(held.current, false);
    show([]);
    setProblem(null);
  };

  return {
    files,
    problem,
    hold,
    reading: () => inFlight.current.count > 0,
    ready: () => inFlight.current.done,
    attachTo,
    taken,
    drop,
  };
}
