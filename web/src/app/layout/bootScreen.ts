// The start-up screen (PL-149 round 2): PeckList's bird on its green circle in the middle of the
// app's background, and a ring in the app's own colors that turns once a wait passes a second.
// One copy for every stage of a start: the page's own HTML has it before any script runs
// (vite.config.ts writes it into index.html), and LoadingScreen shows the same while the app
// waits. The circle is where and as big as the Android app's launch screen draws it (160 dp in
// the middle of the screen, ic_launch_mark.xml; public/boot.js moves it there from the middle of the
// page, which in the app sits between the system bars), so the hand-over from the phone's screen
// to the page doesn't move. Plain text (no React, no MUI): it is in the page before the app's code
// loads.

/** Forest, the palette a workspace starts with (core/palette.ts), light and dark. */
const LIGHT = '--pl-boot-bg:#FAFAF7;--pl-boot-track:#DCEBD3;--pl-boot-arc:#548049';
const DARK = '--pl-boot-bg:#1B1D1F;--pl-boot-track:#324C2B;--pl-boot-arc:#94B38C';

/**
 * The screen's look. Light or dark follows the device, or the choice the app last showed
 * (`data-boot-theme`, set by public/boot.js before the first paint). Inside the app,
 * LoadingScreen sets the three colors from the theme.
 */
export const BOOT_SCREEN_CSS = [
  `:root{${LIGHT}}`,
  `@media (prefers-color-scheme:dark){:root:not([data-boot-theme=light]){${DARK}}}`,
  `:root[data-boot-theme=dark]{${DARK}}`,
  '.pl-boot{position:fixed;inset:0;display:grid;place-items:center;background:var(--pl-boot-bg)}',
  '.pl-boot-mark{position:relative;width:160px;height:160px;transform:translateY(var(--pl-launch-nudge,0px))}',
  '.pl-boot-mark svg{display:block;width:160px;height:160px}',
  // The ring waits a second before it shows, as LoadingScreen does (SPINNER_AFTER_MS).
  '.pl-boot-spin{position:absolute;inset:-14px;box-sizing:border-box;border-radius:50%;' +
    'border:3px solid var(--pl-boot-track);border-top-color:var(--pl-boot-arc);opacity:0;' +
    'animation:pl-boot-in .2s ease-out 1s forwards,pl-boot-turn .9s linear infinite}',
  '.pl-boot-spin[data-now]{opacity:1;animation:pl-boot-turn .9s linear infinite}',
  '@keyframes pl-boot-in{to{opacity:1}}',
  '@keyframes pl-boot-turn{to{transform:rotate(360deg)}}',
  '@media (prefers-reduced-motion:reduce){.pl-boot-spin,.pl-boot-spin[data-now]{animation-name:pl-boot-in;animation-iteration-count:1}}',
].join('');

/**
 * The bird on its circle, as the Android launch screen draws it (ic_launch_mark.xml): the launcher
 * icon's foreground (ic_launcher_foreground.xml, from public/icon.svg) inside a circle of its
 * middle 72 units.
 */
export const BIRD_MARK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72" aria-hidden="true" focusable="false">' +
  '<circle cx="54" cy="54" r="36" fill="#3C5436"/>' +
  '<g transform="translate(18.7 21.5) scale(1.12)">' +
  '<g transform="translate(4.9 -0.2) scale(0.52)" fill="none" stroke="#ECEFEC" stroke-width="1.5" stroke-linejoin="round">' +
  '<polygon points="6,42 16,36 22,44"/><polygon points="16,36 26,27 30,35"/>' +
  '<polygon points="16,36 30,35 22,44"/><polygon points="26,27 34,17 30,35"/>' +
  '<polygon points="34,17 42,12 41,20"/><polygon points="42,12 49,16 41,20"/>' +
  '<polygon points="34,17 41,20 30,35"/><polygon points="41,20 49,21 46,27"/>' +
  '<polygon points="41,20 46,27 30,35"/><polygon points="46,27 46,36 30,35"/>' +
  '<polygon points="46,36 36,45 30,35"/><polygon points="36,45 22,44 30,35"/>' +
  '<polygon fill="#A6ADA4" points="49,16 58,19 49,21"/>' +
  '<circle fill="#FFFFFF" stroke="none" cx="44" cy="17" r="1.6"/></g>' +
  '<rect x="39" y="13" width="16" height="4" rx="2" fill="#A6ADA4"/>' +
  '<rect x="14" y="28" width="10" height="10" rx="3" fill="#A6ADA4"/>' +
  '<path d="M16.5 33l2 2 3.5-4" fill="none" stroke="#3C5436" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<rect x="28" y="31" width="18" height="4" rx="2" fill="#A6ADA4"/>' +
  '<rect x="14" y="42" width="10" height="10" rx="3" fill="none" stroke="#A6ADA4" stroke-width="2"/>' +
  '<rect x="28" y="45" width="14" height="4" rx="2" fill="#A6ADA4" opacity=".7"/>' +
  '</g></svg>';

/**
 * The screen as the page's HTML has it, inside `#root`: React's first render takes its place.
 * Hidden from screen readers, which hear LoadingScreen's own label once the app runs.
 */
export const BOOT_SCREEN_HTML =
  `<div class="pl-boot" aria-hidden="true"><div class="pl-boot-mark">${BIRD_MARK_SVG}` +
  '<div class="pl-boot-spin"></div></div></div>';
