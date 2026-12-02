import { describe, expect, it } from 'vitest';
import { jpegBytes, pngBytes, webpBytes } from '../../test/pictureBytes.ts';
import { renderThemed } from '../../test/renderApp.tsx';
import { Avatar } from './Avatar.tsx';
import { photoFits } from './photoFits.ts';

// Security N1 (2026-12-02): someone else's photo comes from their profile, which another client
// may have written; its header is read before an <img> decodes it.

const dataUrl = (bytes: Uint8Array, type: string) =>
  `data:${type};base64,${btoa(String.fromCharCode(...bytes))}`;

describe("a profile photo's header", () => {
  it('lets a photo as the app makes it show', () => {
    expect(photoFits(dataUrl(jpegBytes(192, 192), 'image/jpeg'))).toBe(true);
    expect(photoFits(dataUrl(pngBytes(192, 192), 'image/png'))).toBe(true);
    expect(photoFits(dataUrl(webpBytes(192, 192, 'VP8'), 'image/webp'))).toBe(true);
    // Up to 1 megapixel.
    expect(photoFits(dataUrl(pngBytes(1000, 1000), 'image/png'))).toBe(true);
  });

  it('keeps out one declaring more than 1 megapixel, whatever its format', () => {
    expect(photoFits(dataUrl(pngBytes(1001, 1000), 'image/png'))).toBe(false);
    expect(photoFits(dataUrl(webpBytes(16384, 16384, 'VP8L'), 'image/webp'))).toBe(false);
    expect(photoFits(dataUrl(jpegBytes(30000, 30000), 'image/jpeg'))).toBe(false);
  });

  it("keeps out one whose header doesn't read, or that isn't a photo the app makes", () => {
    expect(photoFits(dataUrl(new TextEncoder().encode('hinge'), 'image/png'))).toBe(false);
    // An SVG, a GIF, a link, or a photo past the schema's length.
    expect(photoFits(`data:image/svg+xml;base64,${btoa('<svg/>')}`)).toBe(false);
    expect(photoFits(dataUrl(pngBytes(192, 192), 'image/gif'))).toBe(false);
    expect(photoFits('https://example.com/me.png')).toBe(false);
    expect(photoFits(`data:image/png;base64,${'A'.repeat(90_000)}`)).toBe(false);
  });
});

describe('Avatar', () => {
  it('shows a photo that fits, and the initials for one too large', () => {
    const small = renderThemed(
      <Avatar name="Sam Lee" color="#ccc" photo={dataUrl(pngBytes(192, 192), 'image/png')} />,
    );
    expect(small.container.querySelector('img')).not.toBeNull();
    expect(small.container).not.toHaveTextContent('SL');
    small.unmount();

    const huge = renderThemed(
      <Avatar
        name="Sam Lee"
        color="#ccc"
        photo={dataUrl(webpBytes(16384, 16384, 'VP8L'), 'image/webp')}
      />,
    );
    expect(huge.container.querySelector('img')).toBeNull();
    expect(huge.container).toHaveTextContent('SL');
  });
});
