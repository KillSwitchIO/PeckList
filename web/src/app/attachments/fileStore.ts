import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { sha256Hex } from '../../core/sha256.ts';
import type { BlobStore } from '../../ports/blobs.ts';
import type { FileApi } from '../../ports/sync.ts';
import { useSyncState } from '../sync/syncContext.ts';
import { pictureSize, type PictureSize } from './pictureSize.ts';

/**
 * The SHA-256 of a file's bytes: the browser's own where it offers it (secure origins), else
 * the plain one (core/sha256.ts) for a server reached over http on a home network.
 */
export async function hashFile(file: Blob): Promise<string> {
  const bytes = await file.arrayBuffer();
  if (globalThis.crypto?.subtle && globalThis.isSecureContext !== false) {
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
        '',
      );
    } catch {
      // Some browsers expose subtle and still refuse: the plain one does it.
    }
  }
  return sha256Hex(new Uint8Array(bytes));
}

/** A file: this device's copy, else the server's (kept here from then on); null when neither has it. */
export async function loadFile(
  sha256: string,
  blobs: BlobStore,
  files: FileApi | undefined,
): Promise<Blob | null> {
  const here = await blobs.get(sha256);
  if (here) return here;
  const fetched = await files?.download(sha256).catch(() => null);
  if (!fetched) return null;
  await blobs.put(sha256, fetched);
  return fetched;
}

/** The thumbnail's shorter side (px): sharp at 2x in the 96 px tiles. */
const THUMB_SIDE = 192;

/**
 * The most pixels a picture may have to be decoded here, for its thumbnail or in the viewer
 * (Security H1): a 48 MP phone photo fits; a small file declaring 30000 x 30000 doesn't, and it
 * shows and opens as a file.
 */
export const PICTURE_MAX_PIXELS = 50_000_000;

/** How much of a file is read for its size: enough for any header and EXIF ahead of it. */
const HEADER_BYTES = 1024 * 1024;

/**
 * A picture's size from its own header (pictureSize), when it is one this app may decode: null
 * when the header doesn't say, or says more than PICTURE_MAX_PIXELS. The one check for both the
 * thumbnail and the viewer, made before anything decodes it. A header out of reach counts as
 * unreadable: a JPEG with more than HEADER_BYTES of segments before its frame (rare) shows and
 * opens as a file.
 */
export async function decodableSize(blob: Blob): Promise<PictureSize | null> {
  const size = pictureSize(new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer()));
  return size && size.width * size.height <= PICTURE_MAX_PIXELS ? size : null;
}

/** The thumbnail's size for a picture shown `width` x `height`: shorter side 192, never larger. */
function thumbnailSize(width: number, height: number) {
  const scale = Math.min(1, THUMB_SIDE / Math.min(width, height));
  return {
    resizeWidth: Math.max(1, Math.round(width * scale)),
    resizeHeight: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * A small copy of a picture for its tile, or null for none (the tile shows the file's name and
 * size). A camera photo is 12 megapixels or more; drawing that in a 96 px tile makes the browser
 * decode and composite all of it, which flashes and leaves parts of the page unpainted.
 *
 * Nothing is decoded before the file's own header says how large it is (decodableSize, or `known`
 * when the caller has it): one that doesn't say, or is too large, gets none. The one decode asks
 * for the small size as the picture shows, turned or not, so a browser that can decode downscaled
 * does; a PNG whose turn the bytes read can't settle gets none rather than a whole decode. A
 * picture that fails to decode gets none, never the file itself in its place. A browser that
 * can't resize at all shows the file itself, as before, only within the cap.
 */
export async function thumbnailOf(blob: Blob, known?: PictureSize): Promise<Blob | null> {
  const size = known ?? (await decodableSize(blob));
  if (!size || size.turned === null) return null;
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined')
    return blob;
  try {
    // The browser turns the picture by its orientation before it resizes it.
    const [width, height] = size.turned ? [size.height, size.width] : [size.width, size.height];
    const small = await createImageBitmap(blob, {
      ...thumbnailSize(width, height),
      resizeQuality: 'medium',
    });
    const canvas = new OffscreenCanvas(small.width, small.height);
    canvas.getContext('2d')?.drawImage(small, 0, 0);
    small.close();
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  } catch {
    return null;
  }
}

// Thumbnails made this visit, by file: reopening a task shows them at once, without decoding
// the picture again. Object URLs (a few KB each), with how many tiles show each one: past
// MAX_THUMBNAILS the oldest no tile shows is let go, and one a tile shows stays until it goes
// (Security N1). Pictures that get none are kept too, so their file is not read again for
// nothing, and those too large to decode (decodableSize), so a tap opens them as a file. Tiles
// read the first two as a store (useSyncExternalStore), told of each change.
const thumbnails = new Map<string, { url: string; shown: number }>();
const noThumbnail = new Set<string>();
const tooLarge = new Set<string>();
const MAX_THUMBNAILS = 300;
let maxThumbnails = MAX_THUMBNAILS;
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** What a tile of `sha256` shows so far this visit: its thumbnail, `skipped` for none, or nothing yet. */
function madeThumbnail(sha256: string): string | 'skipped' | undefined {
  return thumbnails.get(sha256)?.url ?? (noThumbnail.has(sha256) ? 'skipped' : undefined);
}

/** Past MAX_THUMBNAILS, lets go of the oldest thumbnails no tile shows, except `spare`'s. */
function trimThumbnails(spare?: string) {
  let gone = false;
  for (const [sha256, kept] of thumbnails) {
    if (thumbnails.size <= maxThumbnails) break;
    if (kept.shown > 0 || sha256 === spare) continue;
    thumbnails.delete(sha256);
    URL.revokeObjectURL(kept.url);
    gone = true;
  }
  if (gone) changed();
}

/**
 * Keeps `url` as the thumbnail of `sha256`, and returns the one to show. Two tiles of the same
 * file can each make one at once: the first kept stays, and the later copy is let go at once
 * (Security N1), so no URL leaks and no tile is left showing one that was revoked. The one just
 * kept is not let go to make room: its tile is about to show it.
 */
export function keepThumbnail(sha256: string, url: string): string {
  const kept = thumbnails.get(sha256);
  if (kept !== undefined) {
    if (kept.url !== url) URL.revokeObjectURL(url);
    return kept.url;
  }
  thumbnails.set(sha256, { url, shown: 0 });
  trimThumbnails(sha256);
  changed();
  return url;
}

/**
 * A tile shows `url`, the thumbnail of `sha256`: it stays until the tile lets it go, and is the
 * newest again. False when it has been let go already (the tile, told, makes it again).
 */
export function showThumbnail(sha256: string, url: string): boolean {
  const kept = thumbnails.get(sha256);
  if (kept?.url !== url) return false;
  kept.shown += 1;
  thumbnails.delete(sha256);
  thumbnails.set(sha256, kept);
  return true;
}

/** A tile no longer shows `url`: past MAX_THUMBNAILS, it may go now. */
export function hideThumbnail(sha256: string, url: string): void {
  const kept = thumbnails.get(sha256);
  if (kept?.url !== url) return;
  kept.shown = Math.max(0, kept.shown - 1);
  trimThumbnails();
}

/** Whether a tap on this picture opens it as a file: its header says it is too large to decode. */
export function opensAsFile(sha256: string): boolean {
  return tooLarge.has(sha256);
}

/** For tests: keep only `count` thumbnails no tile shows (MAX_THUMBNAILS when not given). */
export function limitThumbnails(count = MAX_THUMBNAILS): void {
  maxThumbnails = count;
}

/** For tests: forget the thumbnails made so far. */
export function forgetThumbnails(): void {
  thumbnails.clear();
  noThumbnail.clear();
  tooLarge.clear();
  changed();
}

/**
 * Pictures larger than this (bytes) get a thumbnail only from this device's own copy: one only the
 * server has is not downloaded just to draw a 96 px tile (Manager, 2026-12-01). It opens as before.
 */
export const THUMBNAIL_DOWNLOAD_MAX = 5 * 1024 * 1024;

/**
 * An object URL for a file while the component shows it (a picture's full size), or `missing`
 * when neither this device nor the server has it (yet), or `tooLarge` when its header says it is
 * too large to decode (decodableSize): the viewer opens it as a file instead. With `thumbnail`, a
 * small copy instead, made once and kept for the visit while any tile shows it; `skipped` when
 * the picture is over THUMBNAIL_DOWNLOAD_MAX (`size`) and only the server has it, or gets no
 * thumbnail (thumbnailOf).
 */
export function useFileUrl(
  sha256: string,
  type: string,
  wanted: boolean,
  thumbnail = false,
  size = 0,
): string | 'missing' | 'skipped' | 'tooLarge' | null {
  const blobs = useSyncState((state) => state.blobs);
  const files = useSyncState((state) => state.transport.files);
  // A thumbnail made (or found to get none) this visit, by this tile or another; gone again when
  // the cache lets it go, and then this tile makes it again.
  const made = useSyncExternalStore(subscribe, () =>
    thumbnail ? madeThumbnail(sha256) : undefined,
  );
  const [loaded, setLoaded] = useState<string | 'missing' | 'skipped' | 'tooLarge' | null>(null);
  useEffect(() => {
    if (!wanted || made !== undefined) return;
    let live = true;
    let full: string | null = null;
    const skip = thumbnail && size > THUMBNAIL_DOWNLOAD_MAX;
    const load: Promise<Blob | 'skipped' | null> = skip
      ? blobs.get(sha256).then((here) => here ?? 'skipped')
      : loadFile(sha256, blobs, files);
    void load
      .then(async (blob) => {
        if (!blob || blob === 'skipped') return blob;
        const typed = blob.type ? blob : new Blob([blob], { type });
        const known = await decodableSize(typed);
        if (!known) tooLarge.add(sha256);
        if (!thumbnail) return known ? typed : 'tooLarge';
        const small = known && (await thumbnailOf(typed, known));
        if (small) return small;
        noThumbnail.add(sha256);
        changed();
        return 'kept';
      })
      .then((shown) => {
        if (shown === 'kept') return;
        if (shown === 'skipped' || shown === 'tooLarge' || !shown) {
          if (live) setLoaded(shown || 'missing');
          return;
        }
        const next = URL.createObjectURL(shown);
        // A thumbnail goes to the store, which tells every tile of the file.
        if (thumbnail) {
          keepThumbnail(sha256, next);
          return;
        }
        if (!live) {
          URL.revokeObjectURL(next);
          return;
        }
        full = next;
        setLoaded(next);
      });
    return () => {
      live = false;
      if (full) URL.revokeObjectURL(full);
    };
  }, [sha256, type, wanted, thumbnail, size, blobs, files, made]);
  // While this tile shows a thumbnail, it is held: the cache lets go only of ones no tile shows.
  // Before paint; one let go meanwhile is gone from the store too, and this tile makes it again.
  useLayoutEffect(() => {
    if (made === undefined || made === 'skipped' || !showThumbnail(sha256, made)) return;
    return () => hideThumbnail(sha256, made);
  }, [sha256, made]);
  return made ?? loaded;
}
