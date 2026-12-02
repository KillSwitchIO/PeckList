import { isPhoto } from '../../core/profile.ts';
import { pictureSize } from '../attachments/pictureSize.ts';

/** The most pixels a profile photo may have to be shown: the app makes them 192 x 192. */
export const AVATAR_MAX_PIXELS = 1_000_000;

/**
 * Whether a profile photo may go into an <img> (Security N1, 2026-12-02): one as the app makes
 * them (isPhoto: a base64 JPEG, PNG or WebP data URL within the schema's limit) whose own header
 * (pictureSize, as for attachments) says at most AVATAR_MAX_PIXELS. Someone else's photo comes
 * from their profile, which another client may have written: a few KB can declare 16384 x 16384,
 * and decoding that hangs every tab that shows them. Anything else shows their initials.
 */
export function photoFits(photo: string): boolean {
  if (!isPhoto(photo)) return false;
  try {
    const binary = atob(photo.slice(photo.indexOf(',') + 1));
    const size = pictureSize(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
    return size !== null && size.width * size.height <= AVATAR_MAX_PIXELS;
  } catch {
    return false;
  }
}
