import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';
import { cleanup, configure } from '@testing-library/react';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach } from 'vitest';

// jsdom reads the style sheets' own @media rules against a window it fixes at 1024 px, with no way
// in to change it: its one size object is reached here, so mockViewport('phone') gets a phone's
// CSS. If jsdom moves it, the width stays 1024 and the tests that need a phone's rules fail.
const JSDOM_WIDTH = 1024;
let screenSize: { width: number } | undefined;
try {
  const require = createRequire(import.meta.url);
  const entry = require.resolve('jsdom');
  const environment = require(
    join(entry.slice(0, entry.lastIndexOf('jsdom') + 5), 'lib/jsdom/living/window/environment.js'),
  ) as { getScreenSize: () => { width: number } };
  screenSize = environment.getScreenSize();
} catch {
  // Not this jsdom.
}
(globalThis as { pecklistTestWindowWidth?: (width: number) => void }).pecklistTestWindowWidth = (
  width,
) => {
  if (screenSize) screenSize.width = width;
};

afterEach(() => {
  cleanup();
  if (screenSize) screenSize.width = JSDOM_WIDTH;
});

// Pages that load on first visit (app/lazyPages.ts) appear a moment after the click; on a busy
// runner with coverage that moment passed findBy's default second, and even 3 s for Settings.
// Only a wait that fails takes the whole time.
configure({ asyncUtilTimeout: process.env.CI ? 15_000 : 3000 });

// jsdom has no layout. The notes editor (ProseMirror) asks where things are on screen; answer
// with empty boxes so it can run.
const emptyRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
if (typeof document !== 'undefined') {
  document.elementFromPoint ??= () => null;
  Range.prototype.getBoundingClientRect ??= emptyRect;
  Range.prototype.getClientRects ??= emptyRects;
  Element.prototype.getClientRects ??= emptyRects;
}

// Object URLs for attachment thumbnails: jsdom has none, and Node's own takes only Node's Blobs.
if (typeof URL !== 'undefined') {
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => undefined;
}
