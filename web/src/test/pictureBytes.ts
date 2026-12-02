// The first bytes of pictures, made up for tests: only as much as their headers need, so a test
// can declare any size (30000 x 30000) in a few dozen bytes. Not decodable pictures.

const text = (value: string) => [...value].map((char) => char.charCodeAt(0));
const be16 = (n: number) => [(n >>> 8) & 0xff, n & 0xff];
const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const le16 = (n: number) => [n & 0xff, (n >>> 8) & 0xff];
const le24 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff];
const le32 = (n: number) => [...le16(n & 0xffff), ...le16(n >>> 16)];

/**
 * A PNG's signature and IHDR, then an IDAT. With `exif`, an eXIf chunk too: before the IDAT, its
 * orientation (big-endian unless `little`), or the raw `body` given; after the IDAT when `late`.
 */
export function pngBytes(
  width: number,
  height: number,
  exif?: { orientation?: number; little?: boolean; body?: number[]; late?: boolean },
): Uint8Array<ArrayBuffer> {
  const ihdr = [...be32(13), ...text('IHDR'), ...be32(width), ...be32(height), 8, 6, 0, 0, 0];
  const body = exif ? (exif.body ?? exifTiff(exif.orientation ?? 1, !!exif.little)) : [];
  const exifChunk = exif ? [...be32(body.length), ...text('eXIf'), ...body, 0, 0, 0, 0] : [];
  const idat = [...be32(0), ...text('IDAT'), 0, 0, 0, 0];
  const chunks = exif?.late ? [...idat, ...exifChunk] : [...exifChunk, ...idat];
  return new Uint8Array([...text('\x89PNG\r\n\x1a\n'), ...ihdr, 0, 0, 0, 0, ...chunks]);
}

/**
 * A GIF's header and logical screen, a global colour table (4 colours), a graphic control
 * extension, then its first frame's descriptor: the whole screen unless `frame` says otherwise.
 */
export function gifBytes(
  width: number,
  height: number,
  frame: { left?: number; top?: number; width?: number; height?: number } = {},
): Uint8Array<ArrayBuffer> {
  const colours = new Array<number>(12).fill(0);
  const control = [0x21, 0xf9, 4, 0, 0, 0, 0, 0];
  const descriptor = [
    0x2c,
    ...le16(frame.left ?? 0),
    ...le16(frame.top ?? 0),
    ...le16(frame.width ?? width),
    ...le16(frame.height ?? height),
    0,
  ];
  return new Uint8Array([
    ...text('GIF89a'),
    ...le16(width),
    ...le16(height),
    0x81,
    0,
    0,
    ...colours,
    ...control,
    ...descriptor,
    2,
    0,
    0x3b,
  ]);
}

/** An EXIF TIFF stream with one orientation tag, in either byte order. */
function exifTiff(orientation: number, little: boolean): number[] {
  const u16 = little ? le16 : be16;
  const u32 = little ? le32 : be32;
  return [
    ...text(little ? 'II' : 'MM'),
    ...u16(42),
    ...u32(8),
    ...u16(1),
    ...u16(0x0112),
    ...u16(3),
    ...u32(1),
    ...u16(orientation),
    0,
    0,
    ...u32(0),
  ];
}

/**
 * A JPEG's SOI, an APP1 EXIF with `orientation` when given, and a frame header (SOF0, or SOF2
 * when `progressive`).
 */
export function jpegBytes(
  width: number,
  height: number,
  options: { orientation?: number; little?: boolean; progressive?: boolean } = {},
): Uint8Array<ArrayBuffer> {
  const app0 = [0xff, 0xe0, ...be16(16), ...text('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const exif =
    options.orientation === undefined
      ? []
      : (() => {
          const body = [...text('Exif\0\0'), ...exifTiff(options.orientation, !!options.little)];
          return [0xff, 0xe1, ...be16(body.length + 2), ...body];
        })();
  const sof = [
    0xff,
    options.progressive ? 0xc2 : 0xc0,
    ...be16(17),
    8,
    ...be16(height),
    ...be16(width),
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ];
  return new Uint8Array([0xff, 0xd8, ...app0, ...exif, ...sof, 0xff, 0xda, 0, 2]);
}

/** A WebP of each kind: lossy (VP8), lossless (VP8L), or extended (VP8X, with an EXIF flag). */
export function webpBytes(
  width: number,
  height: number,
  kind: 'VP8' | 'VP8L' | 'VP8X' = 'VP8',
  exif = false,
): Uint8Array<ArrayBuffer> {
  let chunk: number[];
  if (kind === 'VP8') {
    chunk = [
      ...text('VP8 '),
      ...le32(10),
      0,
      0,
      0,
      0x9d,
      0x01,
      0x2a,
      ...le16(width),
      ...le16(height),
    ];
  } else if (kind === 'VP8L') {
    const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
    chunk = [...text('VP8L'), ...le32(5), 0x2f, ...le32(bits >>> 0)];
  } else {
    chunk = [
      ...text('VP8X'),
      ...le32(10),
      exif ? 0x08 : 0,
      0,
      0,
      0,
      ...le24(width - 1),
      ...le24(height - 1),
    ];
  }
  return new Uint8Array([...text('RIFF'), ...le32(chunk.length + 4), ...text('WEBP'), ...chunk]);
}

/** An ISO box of `type` around `body`. */
const box = (type: string, body: number[]) => [...be32(8 + body.length), ...text(type), ...body];

/** Two parts of a file, one after the other. */
function joined(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/**
 * A well-formed AVIF's boxes: ftyp (`brands`, avif and mif1 by default), then `before`, then
 * meta > iprp > ipco with an `ispe` for each size, and an `irot` when `turned`. No image data.
 */
export function avifBytes(
  sizes: [number, number][],
  options: { turned?: boolean; brands?: string[]; before?: Uint8Array } = {},
): Uint8Array<ArrayBuffer> {
  const brands = options.brands ?? ['avif', 'mif1'];
  const ftyp = box('ftyp', [...text(brands[0]!), ...be32(0), ...brands.flatMap(text)]);
  const properties = [
    ...sizes.flatMap(([width, height]) =>
      box('ispe', [0, 0, 0, 0, ...be32(width), ...be32(height)]),
    ),
    ...(options.turned ? box('irot', [1]) : []),
  ];
  const handler = box('hdlr', [
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...text('pict'),
    ...new Array<number>(13).fill(0),
  ]);
  const meta = box('meta', [0, 0, 0, 0, ...handler, ...box('iprp', box('ipco', properties))]);
  return joined(new Uint8Array(ftyp), options.before ?? new Uint8Array(), new Uint8Array(meta));
}

/** A File of these bytes, typed as a picture. */
export function pictureFile(bytes: Uint8Array<ArrayBuffer>, name: string, type: string): File {
  return new File([bytes], name, { type });
}
