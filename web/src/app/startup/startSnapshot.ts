// Plan C (Ben, 2026-12-04): a start shows the last-seen first screen from a saved copy while the
// live one loads. The copy is the page as it last showed the view the app opens on, scrubbed down
// to how it looks: class names, styles and text (titles, list and tag names), and the CSS rules
// those class names need. public/boot-snapshot.js puts it on screen before the app's code runs,
// over the page, display only: hidden from screen readers, inert, and every tap and key on it is
// swallowed. The live screen takes its place the moment its first rows are drawn (dropStartSnapshot).
//
// It shows only for the same app build, view, day and time zone, light or dark, language and
// window width: a new day never shows yesterday's Today. It is cleared on sign-out, on starting
// over and on any change of whose workspace this is (workspaceStore), and never kept by a tab
// viewing the app as someone else.

import { localTimeZone, todayIn } from '../../core/dates.ts';
import { forgetReminderNote } from '../support/reminderNote.ts';
import { ROWS_MARK } from '../tasks/rowsMark.ts';

/** Where the copy is kept (read by public/boot-snapshot.js under the same name). */
export const SNAPSHOT_STORAGE = 'pecklist.startSnapshot';
/** Set (to anything) to never keep or show a copy: the e2e specs set it, except the one about it. */
export const SNAPSHOT_OFF = 'pecklist.startSnapshot.off';
/** The copy on screen (public/boot-snapshot.js makes it). */
export const SNAPSHOT_ID = 'pl-snapshot';
/** Left in the performance timeline when the copy goes on screen (public/boot-snapshot.js). */
export const SNAPSHOT_MARK = 'pecklist:snapshot';
/** A copy past this size (characters) is not kept: localStorage holds about five million. */
export const SNAPSHOT_MAX = 600_000;

/** What a copy must match to be shown: computed the same way at a start (public/boot-snapshot.js). */
export interface SnapshotKey {
  /** The app's build (the entry script's name, written into the page by vite.config.ts). */
  build: string;
  /** The view: the address's path (the root is Today) and query. */
  path: string;
  /** The time zone "today" is in, and today's date there. */
  zone: string;
  day: string;
  /** The device's own time zone. */
  deviceZone: string;
  scheme: 'light' | 'dark';
  /** The language picked on this device (or none), and the browser's. */
  language: string;
  width: number;
}

export interface StartSnapshot extends SnapshotKey {
  v: 1;
  /** Whose workspace it shows. */
  owner: string;
  /** The page's background, behind the copy. */
  background: string;
  /** The window had a scroll bar: so does the copy, or it would be that much wider. */
  scrollBar: boolean;
  html: string;
  css: string;
}

const KEY_FIELDS: readonly (keyof SnapshotKey)[] = [
  'build',
  'path',
  'zone',
  'day',
  'deviceZone',
  'scheme',
  'language',
  'width',
];

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The view a start of this address opens: the root redirects to Today before the first render. */
export function viewPath(
  location: Pick<Location, 'pathname' | 'search'> = window.location,
): string {
  return (location.pathname === '/' ? '/today' : location.pathname) + location.search;
}

/** The view this page started on: a copy is kept only of that, for the next start of it. */
const startedOn = typeof window === 'undefined' ? '' : viewPath();

/**
 * Set once the copy is forgotten: this page keeps no other until it draws task rows again (the
 * workspace that replaced it showing its own). Between a sign-out's forget and the sign-in page, a
 * save would keep the emptied shell, which may still show the old account's name (Security N2);
 * that shell draws no rows. A first sign-in's account does, so its first visit keeps a copy (QA,
 * 0.18.0-rc.2: only the second one did).
 */
let cleared = false;

/** Task rows were put on the page (TaskRow, by way of useRowsMark): copies may be kept again. */
export function noteRowsDrawn(): void {
  cleared = false;
}

function build(): string {
  return document.querySelector('script[data-build]')?.getAttribute('data-build') ?? '';
}

function scheme(): 'light' | 'dark' {
  const stored = storage()?.getItem('pecklist.themeMode');
  if (stored === 'light' || stored === 'dark') return stored;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function language(): string {
  const chosen = storage()?.getItem('pecklist.language') ?? '';
  const browser = navigator.languages?.length ? navigator.languages : [navigator.language];
  return `${chosen}|${browser.join(',')}`;
}

/** The key of the page as it is now. */
export function currentKey(now = Date.now()): SnapshotKey {
  const zone = localTimeZone();
  return {
    build: build(),
    path: viewPath(),
    zone,
    day: todayIn(zone, now),
    deviceZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    scheme: scheme(),
    language: language(),
    width: window.innerWidth,
  };
}

/** Whether a copy was made for a page with this key. */
export function sameKey(a: SnapshotKey, b: SnapshotKey): boolean {
  return KEY_FIELDS.every((field) => a[field] === b[field]);
}

/** Never kept in a tab viewing the app as someone else (store/viewAs.ts), nor when turned off. */
function keeping(): boolean {
  const kept = storage();
  if (!kept || kept.getItem(SNAPSHOT_OFF) !== null) return false;
  try {
    if (/^#view-as=/.test(window.location.hash) || sessionStorage.getItem('pecklist.viewAs')) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

// Only these attributes stay: how it looks, and the drawing of icons. Everything else goes (ids,
// labels, roles, links, sources, values, handlers), so nothing in the copy can be found, followed,
// loaded or read out, and the e2e specs' selectors never match it. public/boot-snapshot.js applies
// the same two lists again when it reads a copy (the tests hold them equal), so a copy changed in
// storage once can't bring anything else back at every start.
export const KEPT_ATTRIBUTES: readonly string[] = [
  'class',
  'style',
  'placeholder',
  'type',
  'disabled',
  'checked',
  'viewbox',
  'd',
  'fill',
  'fill-rule',
  'clip-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'opacity',
  'transform',
  'points',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'width',
  'height',
  'xmlns',
  // The Today icon's day of the month, which its CSS draws from it (icons/TodayIcon.tsx).
  'data-day',
];
const KEPT = new Set(KEPT_ATTRIBUTES);

/**
 * Pictures (avatars) and anything that loads, runs, navigates or posts: their boxes keep their
 * size without them.
 */
export const DROPPED_ELEMENTS =
  'script,style,link,meta,base,form,iframe,frame,frameset,object,embed,portal,img,picture,video,' +
  'audio,canvas,image,use,foreignObject,animate,animateMotion,animateTransform,set,template,' +
  'noscript,math';

/** A copy of the page down to how it looks (see KEPT_ATTRIBUTES). */
function scrub(copy: Element) {
  for (const element of Array.from(copy.querySelectorAll(DROPPED_ELEMENTS))) element.remove();
  for (const element of [copy, ...Array.from(copy.querySelectorAll('*'))]) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (!KEPT.has(name)) element.removeAttribute(attribute.name);
      // A style's picture would be fetched at the start.
      else if (name === 'style' && /url\s*\(/i.test(attribute.value))
        element.removeAttribute('style');
    }
    // Whatever was being typed stays out.
    if (element.tagName === 'TEXTAREA') element.textContent = '';
  }
}

/** The page's CSS-in-JS rules the copy uses, and the page-wide ones (body, fonts, animations). */
function rulesFor(copy: Element): string {
  const used = new Set<string>();
  for (const element of [copy, ...Array.from(copy.querySelectorAll('[class]'))]) {
    element.classList.forEach((name) => used.add(name));
  }
  const rules: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    const owner = sheet.ownerNode;
    if (!(owner instanceof HTMLStyleElement) || !owner.hasAttribute('data-emotion')) continue;
    let list: CSSRuleList;
    try {
      list = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(list)) {
      const text = rule.cssText;
      const classes = text.match(/\.css-[\w-]+/g);
      if (!classes || classes.some((name) => used.has(name.slice(1)))) rules.push(text);
    }
  }
  return rules.join('');
}

const CUT = 'data-pl-cut';

/**
 * Keeps a copy of the page for the next start of this view (see the top of this file). Only of a
 * view showing task rows, at the top, with nothing open over it and no details panel (notes stay
 * out). Returns whether it kept one.
 */
export function saveStartSnapshot(owner: string | null | undefined, now = Date.now()): boolean {
  if (!owner || cleared || !keeping()) return false;
  if (viewPath() !== startedOn || window.scrollY !== 0) return false;
  if (performance.getEntriesByName(ROWS_MARK).length === 0) return false;
  if (document.getElementById(SNAPSHOT_ID)) return false;
  const root = document.getElementById('root');
  if (!root?.firstElementChild || root.querySelector('.pl-boot')) return false;
  if (document.querySelector('[role="dialog"],[role="alertdialog"],.MuiModal-root,aside')) {
    return false;
  }
  // Only the first screen: rows below it are cut.
  const below = Array.from(root.querySelectorAll('li')).filter(
    (row) => row.getBoundingClientRect().top > window.innerHeight,
  );
  for (const row of below) row.setAttribute(CUT, '');
  const copy = root.cloneNode(true) as HTMLElement;
  for (const row of below) row.removeAttribute(CUT);
  for (const row of Array.from(copy.querySelectorAll(`[${CUT}]`))) row.remove();
  scrub(copy);
  const snapshot: StartSnapshot = {
    v: 1,
    ...currentKey(now),
    owner,
    background: getComputedStyle(document.body).backgroundColor,
    scrollBar: document.documentElement.clientWidth < window.innerWidth,
    html: copy.innerHTML,
    css: rulesFor(copy),
  };
  const text = JSON.stringify(snapshot);
  if (text.length > SNAPSHOT_MAX) return false;
  try {
    storage()?.setItem(SNAPSHOT_STORAGE, text);
    return true;
  } catch {
    // Full: no copy, and the start shows the start-up screen as before.
    return false;
  }
}

/** The kept copy, if any (for the tests and the owner check). */
export function keptSnapshot(): StartSnapshot | null {
  try {
    const text = storage()?.getItem(SNAPSHOT_STORAGE);
    return text ? (JSON.parse(text) as StartSnapshot) : null;
  } catch {
    return null;
  }
}

/**
 * Forgets the copy (sign-out, starting over, someone else's workspace), and keeps none until the
 * page draws task rows again.
 */
export function clearStartSnapshot(): void {
  cleared = true;
  // And whose workspace the supporter reminder last showed for (Security N1 on !632).
  forgetReminderNote();
  try {
    storage()?.removeItem(SNAPSHOT_STORAGE);
  } catch {
    // Nothing kept.
  }
}

/**
 * Forgets a copy the tasks have moved on from (useKeepStartSnapshot). This page may keep another
 * once it shows the change.
 */
export function forgetStaleStartSnapshot(): void {
  try {
    storage()?.removeItem(SNAPSHOT_STORAGE);
  } catch {
    // Nothing kept.
  }
}

/**
 * Takes the copy off the screen: the live screen is drawn. In a layout effect, so the next paint
 * shows the live rows straight away.
 */
export function dropStartSnapshot(): void {
  document.getElementById(SNAPSHOT_ID)?.remove();
}

/** The copy is still on screen. */
export function showingStartSnapshot(): boolean {
  return document.getElementById(SNAPSHOT_ID) !== null;
}
