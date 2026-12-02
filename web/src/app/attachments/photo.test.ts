import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodePhoto, photoFromFile, photoName, photoSize } from './photo.ts';

// Tuesday, Dec 1 2026, 09:05:03 local time: the clock is pinned, never the real date.
const NOW = new Date(2026, 11, 1, 9, 5, 3);

/** jsdom draws nothing: a canvas that records what it was asked to draw and gives back a JPEG. */
function fakeCanvas() {
  const drawn: { width: number; height: number }[] = [];
  const types: unknown[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return {
      drawImage: (_frame: unknown, _x: number, _y: number, width: number, height: number) =>
        drawn.push({ width, height }),
    } as never;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    callback: BlobCallback,
    type?: string,
    quality?: unknown,
  ) {
    types.push(type, quality);
    callback(new Blob(['jpeg'], { type: 'image/jpeg' }));
  });
  return { drawn, types };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a photo as it is attached (Ben, 2026-12-01)', () => {
  it('scales the longest side down to 2560 px, never up', () => {
    expect(photoSize(4032, 3024)).toEqual({ width: 2560, height: 1920 });
    expect(photoSize(3024, 4032)).toEqual({ width: 1920, height: 2560 });
    expect(photoSize(1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(photoSize(2560, 10)).toEqual({ width: 2560, height: 10 });
  });

  it('is named by the local time it was taken', () => {
    expect(photoName(NOW)).toBe('Photo 2026-12-01 090503.jpg');
  });

  it('is drawn afresh as a JPEG at the scaled size', async () => {
    const canvas = fakeCanvas();
    const photo = await encodePhoto(document.createElement('video'), 4000, 3000, NOW);
    expect(canvas.drawn).toEqual([{ width: 2560, height: 1920 }]);
    expect(canvas.types).toEqual(['image/jpeg', 0.85]);
    expect(photo.name).toBe('Photo 2026-12-01 090503.jpg');
    expect(photo.type).toBe('image/jpeg');
  });

  it('re-encodes the camera app’s photo, and refuses one it can’t read rather than attach it raw', async () => {
    const canvas = fakeCanvas();
    const close = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve({ width: 4032, height: 3024, close })),
    );
    // The original, with whatever metadata the camera app wrote; what comes back is new bytes.
    const original = new File(['exif and pixels'], 'JPEG_20261201_090503.jpg', {
      type: 'image/jpeg',
    });
    const photo = await photoFromFile(original, NOW);
    expect(photo).not.toBe(original);
    expect(photo.name).toBe('Photo 2026-12-01 090503.jpg');
    expect(await photo.text()).toBe('jpeg');
    expect(canvas.drawn).toEqual([{ width: 2560, height: 1920 }]);
    expect(close).toHaveBeenCalledOnce();

    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.reject(new Error('not an image'))),
    );
    await expect(photoFromFile(original, NOW)).rejects.toThrow('not an image');
  });
});
