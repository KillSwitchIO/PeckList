// A picture's size from its first bytes, before anything decodes it (Security H1, 2026-12-02): a
// file of a few KB can declare 30000 x 30000 pixels, and decoding that for a 96 px tile hangs or
// crashes the tab of everyone who sees the task. thumbnailOf reads this first and skips the
// thumbnail for a picture too large, or one whose header it can't read.

export interface PictureSize {
  /** Pixels across and down, as stored. */
  width: number;
  height: number;
  /**
   * Whether it shows turned a quarter (EXIF orientation 5 to 8, in a JPEG or a PNG), so width and
   * height swap on screen, read as Chrome and Firefox read it. `null`: a PNG whose image data lies
   * past the bytes read, so an eXIf chunk that turns it could still come.
   */
  turned: boolean | null;
}

const ascii = (bytes: Uint8Array, at: number, text: string) =>
  at + text.length <= bytes.length &&
  [...text].every((char, index) => bytes[at + index] === char.charCodeAt(0));

const u16be = (bytes: Uint8Array, at: number) => (bytes[at]! << 8) | bytes[at + 1]!;
const u16le = (bytes: Uint8Array, at: number) => bytes[at]! | (bytes[at + 1]! << 8);
const u24le = (bytes: Uint8Array, at: number) =>
  bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
const u32be = (bytes: Uint8Array, at: number) =>
  ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;

/** Both sides above zero, or nothing. */
function sized(width: number, height: number, turned: boolean | null): PictureSize | null {
  return width > 0 && height > 0 ? { width, height, turned } : null;
}

/**
 * The orientation tag (1 to 8) of a TIFF stream in `bytes` from `start` to `end` (EXIF's body);
 * 1 when it has none, null when the stream can't be read.
 */
export function tiffOrientation(bytes: Uint8Array, start: number, end: number): number | null {
  end = Math.min(end, bytes.length);
  if (start + 8 > end) return null;
  const little = ascii(bytes, start, 'II');
  if (!little && !ascii(bytes, start, 'MM')) return null;
  const u16 = (at: number) => (little ? u16le(bytes, at) : u16be(bytes, at));
  const u32 = (at: number) =>
    little ? (u16le(bytes, at) | (u16le(bytes, at + 2) << 16)) >>> 0 : u32be(bytes, at);
  if (u16(start + 2) !== 42) return null;
  const directory = start + u32(start + 4);
  if (directory + 2 > end) return null;
  const count = u16(directory);
  for (let index = 0; index < count; index += 1) {
    const entry = directory + 2 + index * 12;
    if (entry + 12 > end) return null;
    // A SHORT value sits in the first two bytes of the value field, in either byte order.
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return 1;
}

/**
 * A PNG's size, turned as Chrome and Firefox show it: by the first eXIf chunk before the image
 * data, and nothing else (both checked, 2026-12-02: one after IDAT, a second one, one that doesn't
 * read, one starting "Exif\0\0" or an orientation past 8 all leave it upright).
 */
function png(bytes: Uint8Array): PictureSize | null {
  if (!ascii(bytes, 12, 'IHDR') || bytes.length < 24) return null;
  const width = u32be(bytes, 16);
  const height = u32be(bytes, 20);
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = u32be(bytes, at);
    if (ascii(bytes, at + 4, 'IDAT')) return sized(width, height, false);
    if (ascii(bytes, at + 4, 'eXIf')) {
      // Cut short by the read: its turn can't be told.
      if (at + 8 + length > bytes.length) return sized(width, height, null);
      const orientation = tiffOrientation(bytes, at + 8, at + 8 + length);
      return sized(width, height, orientation !== null && orientation >= 5 && orientation <= 8);
    }
    at += 12 + length;
  }
  // The image data lies past the bytes read: an eXIf could still come before it.
  return sized(width, height, null);
}

/**
 * A GIF's size: its logical screen, or more where the first frame reaches past it (Dev 2's review):
 * Chrome and Firefox decode at the frame's size, and Chrome adds its offset, so a 10 x 10 screen
 * with a 30000 x 30000 frame is decoded at 30000 x 30000. Null when that frame isn't in reach.
 */
function gif(bytes: Uint8Array): PictureSize | null {
  if (bytes.length < 13) return null;
  const packed = bytes[10]!;
  // The global colour table, when there is one: 3 bytes for each of 2^(N+1) colours.
  let at = 13 + ((packed & 0x80) !== 0 ? 3 * (2 << (packed & 0x07)) : 0);
  while (at < bytes.length) {
    const block = bytes[at];
    if (block === 0x2c) {
      if (at + 10 > bytes.length) return null;
      const right = u16le(bytes, at + 1) + u16le(bytes, at + 5);
      const bottom = u16le(bytes, at + 3) + u16le(bytes, at + 7);
      return sized(Math.max(u16le(bytes, 6), right), Math.max(u16le(bytes, 8), bottom), false);
    }
    // Only extensions come before the first frame; anything else (the end) means no frame.
    if (block !== 0x21) return null;
    at += 2; // the introducer and its label
    for (;;) {
      if (at >= bytes.length) return null;
      const length = bytes[at]!;
      at += 1 + length;
      if (length === 0) break;
    }
  }
  return null;
}

/**
 * A JPEG's frame size (SOF), turned by its EXIF orientation when that comes first, as it does. As
 * Chrome and Firefox show it (both checked, 2026-12-02): the first EXIF segment decides, and one
 * that doesn't read leaves it upright, even with a later one that does.
 */
function jpeg(bytes: Uint8Array): PictureSize | null {
  let orientation: number | undefined;
  for (let at = 2; at + 4 <= bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2; // markers with no length
      continue;
    }
    // The image data or the end, and no frame header yet.
    if (marker === 0xda || marker === 0xd9) return null;
    const length = u16be(bytes, at + 2);
    if (length < 2) return null;
    const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (frame) {
      if (at + 9 > bytes.length) return null;
      // A height of 0 is given later (DNL): unknown here.
      const turned = orientation !== undefined && orientation >= 5 && orientation <= 8;
      return sized(u16be(bytes, at + 7), u16be(bytes, at + 5), turned);
    }
    if (marker === 0xe1 && orientation === undefined && ascii(bytes, at + 4, 'Exif\0\0')) {
      orientation = tiffOrientation(bytes, at + 10, at + 2 + length) ?? 1;
    }
    at += 2 + length;
  }
  return null;
}

function webp(bytes: Uint8Array): PictureSize | null {
  if (ascii(bytes, 12, 'VP8 ')) {
    // A key frame's start code, then 14-bit width and height.
    if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a)
      return null;
    return sized(u16le(bytes, 26) & 0x3fff, u16le(bytes, 28) & 0x3fff, false);
  }
  if (ascii(bytes, 12, 'VP8L')) {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
    const bits = (bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)) >>> 0;
    return sized((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1, false);
  }
  if (ascii(bytes, 12, 'VP8X')) {
    if (bytes.length < 30) return null;
    // Chrome and Firefox show a WebP as stored, its EXIF orientation unused (checked 2026-12-02).
    return sized(u24le(bytes, 24) + 1, u24le(bytes, 27) + 1, false);
  }
  return null;
}

/**
 * A PNG, GIF, JPEG or WebP's size from its first bytes; null when they don't say.
 *
 * Never an AVIF's (Security's recheck): its `ispe` is the container's word, and the AV1 decoder
 * allocates the frame at its own sequence header's size before anything compares the two, so a
 * file saying 100 x 100 can hold a 16384 x 16384 frame. AVIF pictures show as files.
 */
export function pictureSize(bytes: Uint8Array): PictureSize | null {
  if (ascii(bytes, 0, '\x89PNG\r\n\x1a\n')) return png(bytes);
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) return gif(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg(bytes);
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return webp(bytes);
  return null;
}
