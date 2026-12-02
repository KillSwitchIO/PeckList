import { describe, expect, it } from 'vitest';
import { avifBytes, gifBytes, jpegBytes, pngBytes, webpBytes } from '../../test/pictureBytes.ts';
import { pictureSize } from './pictureSize.ts';

// Security H1: a picture's size is read from its header before anything decodes it.

describe("a picture's size from its header", () => {
  it('reads PNG, GIF, JPEG and WebP', () => {
    expect(pictureSize(pngBytes(640, 480))).toEqual({ width: 640, height: 480, turned: false });
    expect(pictureSize(gifBytes(320, 200))).toEqual({ width: 320, height: 200, turned: false });
    expect(pictureSize(jpegBytes(4000, 3000))).toEqual({
      width: 4000,
      height: 3000,
      turned: false,
    });
    expect(pictureSize(jpegBytes(4000, 3000, { progressive: true }))?.width).toBe(4000);
    expect(pictureSize(webpBytes(800, 600, 'VP8'))).toEqual({
      width: 800,
      height: 600,
      turned: false,
    });
    expect(pictureSize(webpBytes(800, 600, 'VP8L'))).toEqual({
      width: 800,
      height: 600,
      turned: false,
    });
    expect(pictureSize(webpBytes(800, 600, 'VP8X'))).toEqual({
      width: 800,
      height: 600,
      turned: false,
    });
  });

  it('reads the huge sizes a small file can declare', () => {
    for (const bytes of [
      pngBytes(30000, 30000),
      jpegBytes(30000, 30000),
      webpBytes(16383, 16383, 'VP8'),
      webpBytes(30000, 30000, 'VP8X'),
    ]) {
      const size = pictureSize(bytes)!;
      expect(size.width * size.height).toBeGreaterThan(50_000_000);
    }
  });

  it("knows a JPEG's EXIF turn, in either byte order", () => {
    expect(pictureSize(jpegBytes(4000, 3000, { orientation: 6 }))?.turned).toBe(true);
    expect(pictureSize(jpegBytes(4000, 3000, { orientation: 8, little: true }))?.turned).toBe(true);
    expect(pictureSize(jpegBytes(4000, 3000, { orientation: 3 }))?.turned).toBe(false);
    // Past the eight orientations the tag has: not a turn.
    expect(pictureSize(jpegBytes(4000, 3000, { orientation: 9 }))?.turned).toBe(false);
    expect(pictureSize(jpegBytes(4000, 3000, { orientation: 1, little: true }))?.turned).toBe(
      false,
    );
  });

  it("takes a JPEG's first EXIF only, and one that doesn't read as upright", () => {
    /** `jpeg` with an EXIF segment of `body` put first. */
    const first = (jpeg: Uint8Array, body: number[]) => {
      const segment = [...new TextEncoder().encode('Exif\0\0'), ...body];
      const length = segment.length + 2;
      return new Uint8Array([
        0xff,
        0xd8,
        0xff,
        0xe1,
        length >> 8,
        length & 0xff,
        ...segment,
        ...jpeg.slice(2),
      ]);
    };
    const nonsense = [...new TextEncoder().encode('nonsense')];
    // Both browsers: unreadable, upright; and the first decides, even over a later one that reads.
    expect(pictureSize(first(jpegBytes(4000, 3000), nonsense))?.turned).toBe(false);
    expect(pictureSize(first(jpegBytes(4000, 3000, { orientation: 6 }), nonsense))?.turned).toBe(
      false,
    );
    const upright = [...new TextEncoder().encode('MM'), 0, 42, 0, 0, 0, 8, 0, 0];
    expect(pictureSize(first(jpegBytes(4000, 3000, { orientation: 6 }), upright))?.turned).toBe(
      false,
    );
  });

  // As Chrome 156 and Firefox 153 show them (Dev 2's probe, 2026-12-02): a PNG turns by its first
  // eXIf before the image data, and by nothing else; a WebP never turns by its EXIF.
  it("knows a PNG's eXIf turn as browsers apply it", () => {
    const turned = (exif: Parameters<typeof pngBytes>[2]) => pictureSize(pngBytes(800, 600, exif));
    expect(turned({ orientation: 6 })).toEqual({ width: 800, height: 600, turned: true });
    expect(turned({ orientation: 8, little: true })?.turned).toBe(true);
    expect(turned({ orientation: 3 })?.turned).toBe(false);
    expect(turned({ orientation: 9 })?.turned).toBe(false);
    // After the image data, unreadable, or with JPEG's "Exif\0\0" in front: shown upright.
    expect(turned({ orientation: 6, late: true })?.turned).toBe(false);
    expect(turned({ body: [...new TextEncoder().encode('nonsense')] })?.turned).toBe(false);
    expect(turned({ body: [...new TextEncoder().encode('Exif\0\0MM')] })?.turned).toBe(false);
  });

  it("says when a PNG's turn lies past the bytes read", () => {
    const whole = pngBytes(800, 600, { orientation: 6 });
    // The eXIf cut short, or the image data (and so a possible eXIf) not reached.
    expect(pictureSize(whole.slice(0, whole.length - 20))?.turned).toBeNull();
    expect(pictureSize(pngBytes(800, 600).slice(0, 33))).toEqual({
      width: 800,
      height: 600,
      turned: null,
    });
  });

  it('never turns a WebP by its EXIF', () => {
    expect(pictureSize(webpBytes(800, 600, 'VP8X', true))).toEqual({
      width: 800,
      height: 600,
      turned: false,
    });
  });

  it("takes a GIF's first frame where it reaches past the screen (Dev 2's review)", () => {
    expect(pictureSize(gifBytes(10, 10, { width: 30000, height: 30000 }))).toEqual({
      width: 30000,
      height: 30000,
      turned: false,
    });
    // Chrome adds the frame's offset.
    expect(pictureSize(gifBytes(10, 10, { left: 400, top: 300, width: 100, height: 100 }))).toEqual(
      {
        width: 500,
        height: 400,
        turned: false,
      },
    );
    // A frame inside the screen leaves the screen's size.
    expect(
      pictureSize(gifBytes(320, 200, { left: 10, top: 10, width: 50, height: 50 })),
    ).toMatchObject({
      width: 320,
      height: 200,
    });
    // A real 1 x 1 GIF (colour table, control extension, frame), as browsers and tools write it.
    const real = Uint8Array.from(
      atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'),
      (char) => char.charCodeAt(0),
    );
    expect(pictureSize(real)).toEqual({ width: 1, height: 1, turned: false });
    // No frame in reach: no size.
    expect(pictureSize(gifBytes(320, 200).slice(0, 30))).toBeNull();
  });

  it('gives an AVIF no size, however small it says it is (Security recheck)', () => {
    // Its ispe is the container's word; the decoder sizes the frame from the AV1 stream itself.
    expect(pictureSize(avifBytes([[100, 100]]))).toBeNull();
    expect(pictureSize(avifBytes([[1920, 1080]]))).toBeNull();
  });

  it("gives nothing for bytes that aren't a picture it reads, or are cut short", () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(pictureSize(svg)).toBeNull();
    expect(pictureSize(new TextEncoder().encode('hinge'))).toBeNull();
    expect(pictureSize(new Uint8Array())).toBeNull();
    expect(pictureSize(pngBytes(640, 480).slice(0, 20))).toBeNull();
    expect(pictureSize(jpegBytes(640, 480).slice(0, 26))).toBeNull();
    expect(pictureSize(webpBytes(800, 600).slice(0, 26))).toBeNull();
    // A JPEG whose image data starts before any frame header.
    expect(pictureSize(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBeNull();
    // Zero by zero.
    expect(pictureSize(pngBytes(0, 0))).toBeNull();
  });
});
