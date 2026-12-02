// The camera button (Ben, 2026-12-01: "add a camera button to allow us to take a picture and
// directly attach from within the app"): the photo as it is attached, the same on every platform.
import { t } from '../i18n/i18n.ts';
import { fileStamp } from './pastedFiles.ts';

/** The longest side a photo keeps, in pixels: a phone's photo stays well under the size limit. */
export const PHOTO_SIDE = 2560;
const QUALITY = 0.85;

/** A photo's size scaled to at most PHOTO_SIDE on its longest side; never scaled up. */
export function photoSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, PHOTO_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** "Photo 2026-12-01 143005.jpg", in local time. */
export function photoName(now: Date): string {
  return `${t('files.photo', { when: fileStamp(now) })}.jpg`;
}

/**
 * A frame (the live preview, or a decoded photo) as the JPEG that is attached: scaled down and
 * drawn afresh, so it carries none of the original's metadata, its location included. The frame
 * is drawn at once, so a preview can stop as soon as this is called.
 */
export function encodePhoto(
  frame: CanvasImageSource,
  width: number,
  height: number,
  now: Date,
): Promise<File> {
  const size = photoSize(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) return Promise.reject(new Error('no 2d canvas'));
  context.drawImage(frame, 0, 0, size.width, size.height);
  const name = photoName(now);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(new File([blob], name, { type: 'image/jpeg', lastModified: +now }));
        else reject(new Error('the photo could not be encoded'));
      },
      'image/jpeg',
      QUALITY,
    );
  });
}

/**
 * The phone camera app's photo (the Android app) as it is attached. Decoding turns it upright by
 * its EXIF orientation; one that can't be decoded is refused, never attached as it came (it may
 * carry the place it was taken).
 */
export async function photoFromFile(file: File, now: Date): Promise<File> {
  const bitmap = await createImageBitmap(file);
  try {
    return await encodePhoto(bitmap, bitmap.width, bitmap.height, now);
  } finally {
    bitmap.close();
  }
}
