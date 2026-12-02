import { useEffect, useState } from 'react';
import { sha256Hex } from '../../core/sha256.ts';
import type { BlobStore } from '../../ports/blobs.ts';
import type { FileApi } from '../../ports/sync.ts';
import { useSyncState } from '../sync/syncContext.ts';
import { pictureSize } from './pictureSize.ts';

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
 * The most pixels a picture may have for a thumbnail (Security H1): a 48 MP phone photo fits; a
 * small file declaring 30000 x 30000 doesn't, and its tile shows as a file.
 */
export const THUMBNAIL_MAX_PIXELS = 50_000_000;

/** How much of a file is read for its size: enough for any header and EXIF ahead of it. */
const HEADER_BYTES = 1024 * 1024;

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
 * Nothing is decoded before the file's own header says how large it is (Security H1): one that
 * doesn't say, or says more than THUMBNAIL_MAX_PIXELS, gets none. The decode itself asks for the
 * small size, so a browser that can decode downscaled does; where the picture may be turned in a
 * way the header can't settle, it is decoded whole and then shrunk (within the cap). A picture
 * that fails to decode gets none, never the file itself in its place. A browser that can't resize
 * at all shows the file itself, as before, only within the cap.
 */
export async function thumbnailOf(blob: Blob): Promise<Blob | null> {
  const size = pictureSize(new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer()));
  if (!size || size.width * size.height > THUMBNAIL_MAX_PIXELS) return null;
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined')
    return blob;
  try {
    let small: ImageBitmap;
    if (size.turned === null) {
      const full = await createImageBitmap(blob);
      try {
        small = await createImageBitmap(full, {
          ...thumbnailSize(full.width, full.height),
          resizeQuality: 'medium',
        });
      } finally {
        full.close();
      }
    } else {
      // The browser turns the picture by its orientation before it resizes it.
      const [width, height] = size.turned ? [size.height, size.width] : [size.width, size.height];
      small = await createImageBitmap(blob, {
        ...thumbnailSize(width, height),
        resizeQuality: 'medium',
      });
    }
    const canvas = new OffscreenCanvas(small.width, small.height);
    canvas.getContext('2d')?.drawImage(small, 0, 0);
    small.close();
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  } catch {
    return null;
  }
}

// Thumbnails made this visit, by file: reopening a task shows them at once, without decoding
// the picture again. Object URLs, kept until the page closes (a few KB each). Pictures that get
// none are kept too, so their file is not read again for nothing.
const thumbnails = new Map<string, string>();
const noThumbnail = new Set<string>();
const MAX_THUMBNAILS = 300;

/**
 * Keeps `url` as the thumbnail of `sha256`, and returns the one to show. Two tiles of the same
 * file can each make one at once: the first kept stays, and the later copy is let go at once
 * (Security N1), so no URL leaks and no tile is left showing one that was revoked.
 */
export function keepThumbnail(sha256: string, url: string): string {
  const kept = thumbnails.get(sha256);
  if (kept !== undefined) {
    if (kept !== url) URL.revokeObjectURL(url);
    return kept;
  }
  thumbnails.set(sha256, url);
  if (thumbnails.size > MAX_THUMBNAILS) {
    const [oldest, old] = thumbnails.entries().next().value as [string, string];
    thumbnails.delete(oldest);
    URL.revokeObjectURL(old);
  }
  return url;
}

/** For tests: forget the thumbnails made so far. */
export function forgetThumbnails(): void {
  thumbnails.clear();
  noThumbnail.clear();
}

/**
 * Pictures larger than this (bytes) get a thumbnail only from this device's own copy: one only the
 * server has is not downloaded just to draw a 96 px tile (Manager, 2026-12-01). It opens as before.
 */
export const THUMBNAIL_DOWNLOAD_MAX = 5 * 1024 * 1024;

/**
 * An object URL for a file while the component shows it (a picture's full size), or `missing`
 * when neither this device nor the server has it (yet). With `thumbnail`, a small copy instead,
 * made once and kept for the visit; `skipped` when the picture is over THUMBNAIL_DOWNLOAD_MAX
 * (`size`) and only the server has it, or gets no thumbnail (thumbnailOf).
 */
export function useFileUrl(
  sha256: string,
  type: string,
  wanted: boolean,
  thumbnail = false,
  size = 0,
): string | 'missing' | 'skipped' | null {
  const blobs = useSyncState((state) => state.blobs);
  const files = useSyncState((state) => state.transport.files);
  const [url, setUrl] = useState<string | 'missing' | 'skipped' | null>(() =>
    thumbnail ? (thumbnails.get(sha256) ?? (noThumbnail.has(sha256) ? 'skipped' : null)) : null,
  );
  useEffect(() => {
    if (!wanted) return;
    // Made (or found to get none) earlier this visit: the first render already has it.
    if (thumbnail && (thumbnails.has(sha256) || noThumbnail.has(sha256))) return;
    let live = true;
    let made: string | null = null;
    const skip = thumbnail && size > THUMBNAIL_DOWNLOAD_MAX;
    const load: Promise<Blob | 'skipped' | null> = skip
      ? blobs.get(sha256).then((here) => here ?? 'skipped')
      : loadFile(sha256, blobs, files);
    void load
      .then(async (blob) => {
        if (!blob || blob === 'skipped') return blob;
        const typed = blob.type ? blob : new Blob([blob], { type });
        if (!thumbnail) return typed;
        const small = await thumbnailOf(typed);
        if (small) return small;
        noThumbnail.add(sha256);
        return 'skipped';
      })
      .then((shown) => {
        if (shown === 'skipped') {
          if (live) setUrl('skipped');
          return;
        }
        if (!shown) {
          if (live) setUrl('missing');
          return;
        }
        let next = URL.createObjectURL(shown);
        if (thumbnail) {
          next = keepThumbnail(sha256, next);
        } else {
          made = next;
        }
        if (live) setUrl(next);
        else if (!thumbnail) URL.revokeObjectURL(next);
      });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [sha256, type, wanted, thumbnail, size, blobs, files]);
  return url;
}
