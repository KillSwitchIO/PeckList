import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { avifBytes, jpegBytes, pngBytes, webpBytes } from '../../test/pictureBytes.ts';
import {
  decodableSize,
  forgetThumbnails,
  hideThumbnail,
  keepThumbnail,
  showThumbnail,
  thumbnailOf,
} from './fileStore.ts';

afterEach(() => vi.unstubAllGlobals());

type Options = { resizeWidth?: number; resizeHeight?: number; resizeQuality?: string };

/** A browser that decodes, at the size asked for or at `full`; the calls it got, kept. */
function decoder(full = { width: 4000, height: 3000 }) {
  const calls: { source: unknown; options: Options | undefined }[] = [];
  const createImageBitmap = vi.fn((source: unknown, options?: Options) => {
    calls.push({ source, options });
    const size = options?.resizeWidth
      ? { width: options.resizeWidth, height: options.resizeHeight! }
      : full;
    return Promise.resolve({ ...size, close: vi.fn() });
  });
  vi.stubGlobal('createImageBitmap', createImageBitmap);
  const drawn: { width: number; height: number }[] = [];
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(
        public width: number,
        public height: number,
      ) {
        drawn.push({ width, height });
      }
      getContext() {
        return { drawImage: vi.fn() };
      }
      convertToBlob(options: { type: string }) {
        return Promise.resolve(new Blob(['small'], { type: options.type }));
      }
    },
  );
  return { calls, drawn, createImageBitmap };
}

const picture = (bytes: Uint8Array<ArrayBuffer>, type: string) =>
  new Blob([bytes, new Uint8Array(1000)], { type });

describe('picture thumbnails', () => {
  it('shrink a camera photo so its shorter side is 192 px, decoded at that size', async () => {
    const { calls, drawn } = decoder();
    const photo = picture(jpegBytes(4000, 3000), 'image/jpeg');
    const small = await thumbnailOf(photo);
    // One decode, asked for the small size, so a browser that can decodes it downscaled.
    expect(calls).toEqual([
      { source: photo, options: { resizeWidth: 256, resizeHeight: 192, resizeQuality: 'medium' } },
    ]);
    expect(drawn).toEqual([{ width: 256, height: 192 }]);
    expect(small?.type).toBe('image/jpeg');
  });

  it('ask a turned photo for its size as shown (the browser turns it first)', async () => {
    const { calls } = decoder();
    await thumbnailOf(picture(jpegBytes(4000, 3000, { orientation: 6 }), 'image/jpeg'));
    expect(calls[0]!.options).toMatchObject({ resizeWidth: 192, resizeHeight: 256 });
  });

  it('decode a PNG or WebP with EXIF downscaled too, never whole (H1 follow-up)', async () => {
    const { calls } = decoder();
    // A PNG turned by its eXIf: asked for its size as shown, in the one decode.
    await thumbnailOf(picture(pngBytes(800, 600, { orientation: 6 }), 'image/png'));
    // A WebP with EXIF shows as stored.
    await thumbnailOf(picture(webpBytes(800, 600, 'VP8X', true), 'image/webp'));
    expect(calls.map((call) => call.options)).toEqual([
      { resizeWidth: 192, resizeHeight: 256, resizeQuality: 'medium' },
      { resizeWidth: 256, resizeHeight: 192, resizeQuality: 'medium' },
    ]);
  });

  it("give none, decoding nothing, when a PNG's turn lies past the bytes read", async () => {
    const { createImageBitmap } = decoder();
    // 1 MB of other chunks before the image data: an eXIf could still come.
    const late = new Blob(
      [pngBytes(800, 600).slice(0, 33), new Uint8Array([0, 0x10, 0, 0, 116, 69, 88, 116])],
      { type: 'image/png' },
    );
    expect(await thumbnailOf(late)).toBeNull();
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it('never enlarge a small picture', async () => {
    const { calls } = decoder();
    await thumbnailOf(picture(pngBytes(120, 80), 'image/png'));
    expect(calls[0]!.options).toMatchObject({ resizeWidth: 120, resizeHeight: 80 });
  });

  it('skip a picture declaring 30000 x 30000 without decoding it (Security H1)', async () => {
    const { createImageBitmap } = decoder();
    for (const [bytes, type] of [
      [pngBytes(30000, 30000), 'image/png'],
      [jpegBytes(30000, 30000), 'image/jpeg'],
      [webpBytes(30000, 30000, 'VP8X'), 'image/webp'],
    ] as const) {
      expect(await thumbnailOf(picture(bytes, type))).toBeNull();
    }
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it('skip any AVIF without decoding it, however small its ispe (Security recheck)', async () => {
    const { createImageBitmap } = decoder();
    expect(await thumbnailOf(picture(avifBytes([[100, 100]]), 'image/avif'))).toBeNull();
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it('skip a file whose header says no size, an SVG named a PNG included', async () => {
    const { createImageBitmap } = decoder();
    const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: 'image/png' });
    expect(await thumbnailOf(svg)).toBeNull();
    expect(await thumbnailOf(new Blob(['hinge'], { type: 'image/png' }))).toBeNull();
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it('give none, never the file itself, when the decode fails', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('cannot decode')));
    vi.stubGlobal('OffscreenCanvas', function OffscreenCanvas() {});
    expect(await thumbnailOf(picture(pngBytes(640, 480), 'image/png'))).toBeNull();
  });

  it('show the picture itself where the browser cannot resize, only within the cap', async () => {
    const small = picture(pngBytes(640, 480), 'image/png');
    expect(await thumbnailOf(small)).toBe(small);
    expect(await thumbnailOf(picture(pngBytes(30000, 30000), 'image/png'))).toBeNull();
  });
});

describe('thumbnails kept for the visit (Security N1)', () => {
  const revoked: string[] = [];
  beforeEach(() => {
    forgetThumbnails();
    revoked.length = 0;
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void revoked.push(url));
  });
  afterEach(() => vi.restoreAllMocks());

  it('keep the first made for a file and let a later copy go at once', () => {
    expect(keepThumbnail('a1', 'blob:first')).toBe('blob:first');
    // A second tile of the same file finished its own: it shows the first, and its copy goes.
    expect(keepThumbnail('a1', 'blob:second')).toBe('blob:first');
    expect(revoked).toEqual(['blob:second']);
    expect(keepThumbnail('a1', 'blob:first')).toBe('blob:first');
    expect(revoked).toEqual(['blob:second']);
  });

  /** Keeps thumbnails f0 ... f(n-1), each shown by a tile when `shown`. */
  const fill = (count: number, shown: boolean) => {
    for (let index = 0; index < count; index += 1) {
      keepThumbnail(`f${index}`, `blob:f${index}`);
      if (shown) expect(showThumbnail(`f${index}`, `blob:f${index}`)).toBe(true);
    }
  };

  it('let the oldest go past 300, never one a tile still shows (H1 follow-up)', () => {
    fill(300, false);
    expect(showThumbnail('f0', 'blob:f0')).toBe(true);
    keepThumbnail('f300', 'blob:f300');
    // f0 is on screen: the oldest no tile shows goes instead.
    expect(revoked).toEqual(['blob:f1']);
    expect(showThumbnail('f0', 'blob:f0')).toBe(true);
  });

  it('let one go once no tile shows it, when the cache is over', () => {
    fill(300, true);
    // Every one is on screen, and so is the new one: the cache grows rather than revoke them.
    keepThumbnail('f300', 'blob:f300');
    expect(showThumbnail('f300', 'blob:f300')).toBe(true);
    expect(revoked).toEqual([]);
    // Two tiles show f0; it goes when the second lets it go, not before.
    expect(showThumbnail('f0', 'blob:f0')).toBe(true);
    hideThumbnail('f0', 'blob:f0');
    expect(revoked).toEqual([]);
    hideThumbnail('f0', 'blob:f0');
    expect(revoked).toEqual(['blob:f0']);
    // Back at 300: hiding another keeps it.
    hideThumbnail('f1', 'blob:f1');
    expect(revoked).toEqual(['blob:f0']);
  });

  it('never let go of the one just kept, and say so when a tile is too late for one', () => {
    fill(300, true);
    keepThumbnail('f300', 'blob:f300');
    expect(revoked).toEqual([]);
    // Another arrives before f300's tile shows it: f300 is the one no tile shows, and goes.
    keepThumbnail('f301', 'blob:f301');
    expect(revoked).toEqual(['blob:f300']);
    // Its tile is told, and makes it again.
    expect(showThumbnail('f300', 'blob:f300')).toBe(false);
    expect(showThumbnail('f301', 'blob:f301')).toBe(true);
  });
});

describe('the one size check for thumbnail and viewer (H1 follow-up)', () => {
  it('gives the size within the cap, else nothing', async () => {
    expect(await decodableSize(picture(jpegBytes(4000, 3000), 'image/jpeg'))).toEqual({
      width: 4000,
      height: 3000,
      turned: false,
    });
    expect(await decodableSize(picture(pngBytes(30000, 30000), 'image/png'))).toBeNull();
    expect(await decodableSize(picture(avifBytes([[100, 100]]), 'image/avif'))).toBeNull();
    expect(await decodableSize(new Blob(['hinge'], { type: 'image/png' }))).toBeNull();
  });
});
