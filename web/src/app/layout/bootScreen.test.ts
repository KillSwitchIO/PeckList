import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import bootScript from '../../../public/boot.js?raw';
import { buildPalette } from '../../core/palette.ts';
import { BOOT_SCREEN_CSS, BOOT_SCREEN_HTML } from './bootScreen.ts';

// The start-up screen is plain text in the page, written before the app's code runs, so nothing
// ties its colors to the theme but this: they are the palette a workspace starts with.

/** The three colors one rule of the screen's CSS sets. */
function colorsIn(rule: string) {
  const read = (name: string) => new RegExp(`--pl-boot-${name}:(#[0-9A-F]{6})`).exec(rule)?.[1];
  return { bg: read('bg'), track: read('track'), arc: read('arc') };
}

describe('the start-up screen', () => {
  it("is in the app's own light and dark colors", () => {
    const light = buildPalette('light');
    const dark = buildPalette('dark');
    const [root, ...rest] = BOOT_SCREEN_CSS.split('}');
    expect(colorsIn(root!)).toEqual({
      bg: light.background,
      track: light.accentContainer,
      arc: light.accent.fill,
    });
    const darkRule = rest.find((rule) => rule.includes('[data-boot-theme=dark]'))!;
    expect(colorsIn(darkRule)).toEqual({
      bg: dark.background,
      track: dark.accentContainer,
      arc: dark.accent.fill,
    });
    // The device's dark, unless the app last showed light.
    expect(BOOT_SCREEN_CSS).toContain(
      `@media (prefers-color-scheme:dark){:root:not([data-boot-theme=light]){${darkRule.split('{')[1]}}`,
    );
  });

  it('shows the bird, with a ring that waits a second, and nothing for screen readers', () => {
    const page = document.createElement('div');
    page.innerHTML = BOOT_SCREEN_HTML;
    expect(page.querySelector('.pl-boot')).toHaveAttribute('aria-hidden', 'true');
    expect(page.querySelector('.pl-boot-mark svg circle')).toHaveAttribute('fill', '#3C5436');
    expect(page.querySelector('.pl-boot-spin')).not.toBeNull();
    expect(BOOT_SCREEN_CSS).toMatch(/\.pl-boot-spin\{[^}]*animation:pl-boot-in \.2s ease-out 1s/);
  });

  describe('in the Android app', () => {
    afterEach(() => {
      delete (window as { pecklistLaunchNudge?: unknown }).pecklistLaunchNudge;
      document.documentElement.removeAttribute('style');
    });

    /** public/boot.js, as the page runs it before its first paint. */
    const runBootScript = () => {
      new Function(bootScript)();
    };

    it('puts the bird where the phone’s launch screen draws it, not in the middle of the page (Ben, rc.4)', () => {
      // The shell says how far (LaunchPlace): half the difference of the system bars, up.
      (window as { pecklistLaunchNudge?: unknown }).pecklistLaunchNudge = -13.1;
      runBootScript();
      expect(document.documentElement.style.getPropertyValue('--pl-launch-nudge')).toBe('-13.1px');
      expect(BOOT_SCREEN_CSS).toMatch(
        /\.pl-boot-mark\{[^}]*transform:translateY\(var\(--pl-launch-nudge,0px\)\)/,
      );
    });

    it('is the mark the shell measures to meet its launch icon (LaunchHandOver)', () => {
      // The hand-over asks the page where its mark is by this selector; a rename here would leave the
      // icon moving to the middle of the WebView again, with nothing failing.
      const java = readFileSync(
        resolve(
          process.cwd(),
          '../mobile/android/app/src/main/java/com/pecklist/app/LaunchHandOver.java',
        ),
        'utf8',
      );
      const selector = /querySelector\('(\.[\w-]+)'\)/.exec(java)?.[1];
      expect(selector).toBeDefined();
      const host = document.createElement('div');
      host.innerHTML = BOOT_SCREEN_HTML;
      expect(host.querySelector(selector!)).not.toBeNull();
      expect(BOOT_SCREEN_CSS).toContain(selector! + '{');
    });

    it('leaves the bird in the middle of the page anywhere else, or for a value it can’t use', () => {
      runBootScript();
      expect(document.documentElement.style.getPropertyValue('--pl-launch-nudge')).toBe('');
      for (const odd of ['-13', Number.NaN, 5000]) {
        (window as { pecklistLaunchNudge?: unknown }).pecklistLaunchNudge = odd;
        runBootScript();
        expect(document.documentElement.style.getPropertyValue('--pl-launch-nudge')).toBe('');
      }
    });
  });
});
