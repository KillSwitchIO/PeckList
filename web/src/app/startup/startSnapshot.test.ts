import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROWS_MARK } from '../tasks/rowsMark.ts';
import {
  DROPPED_ELEMENTS,
  KEPT_ATTRIBUTES,
  SNAPSHOT_ID,
  SNAPSHOT_MARK,
  SNAPSHOT_MAX,
  SNAPSHOT_OFF,
  SNAPSHOT_STORAGE,
} from './startSnapshot.ts';

// Plan C (Ben, 2026-12-04): the app keeps a copy of the first screen, and public/boot-snapshot.js
// (run here as the page would, before the app) puts it on screen at the next start when nothing
// it was kept for has changed.
const bootScript = readFileSync('public/boot-snapshot.js', 'utf8');

/** A start of the page: public/boot-snapshot.js runs. */
function start() {
  new Function(bootScript)();
  return document.getElementById(SNAPSHOT_ID);
}

const BUILD = '/assets/index-Ab12Cd34.js';
const TODAY = new Date('2026-12-04T15:00:00Z');

function setWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
}

/** Today with a row, as the app draws it, and things a copy must leave out. */
function drawToday() {
  document.head.innerHTML =
    '<style data-emotion="css">.css-row1{display:flex}.css-gone{color:red}body{margin:0}</style>';
  document.body.innerHTML =
    `<script src="/boot-snapshot.js" data-build="${BUILD}"></script>` +
    '<div id="root"><div class="css-row1" id="shell">' +
    '<h1 class="title" aria-label="Today" role="heading">Today</h1>' +
    '<ul><li class="css-row1" data-testid="row" aria-label="Open Buy milk" tabindex="0">' +
    '<span title="Buy milk">Buy milk</span>' +
    '<img src="/api/avatars/1" alt="Sam">' +
    '<math><mi>x</mi></math>' +
    '<a href="/list/abc">Groceries</a>' +
    '<span style="background:url(/api/files/9)">pic</span>' +
    '<svg viewBox="0 0 24 24"><path d="M1 1h2" onclick="alert(1)"></path></svg>' +
    '</li></ul>' +
    '<input placeholder="Add a task" value="half typed secret">' +
    '<textarea>a draft</textarea>' +
    '</div></div>';
  performance.mark(ROWS_MARK);
}

/** The module as a freshly loaded page has it (what it started on, whether it was cleared). */
let page: typeof import('./startSnapshot.ts');

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(TODAY);
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/today');
  setWidth(412);
  drawToday();
  // Loaded on the page it starts on, as a real start loads it.
  vi.resetModules();
  page = await import('./startSnapshot.ts');
});

afterEach(() => {
  performance.clearMarks();
  vi.useRealTimers();
});

describe('the last-seen first screen', () => {
  it('shows at the next start, over the page, display only', () => {
    expect(page.saveStartSnapshot('owner-1')).toBe(true);
    document.body.innerHTML = `<script src="/boot-snapshot.js" data-build="${BUILD}"></script>`;

    const cover = start();

    expect(cover).not.toBeNull();
    expect(cover!.textContent).toContain('Buy milk');
    expect(cover!.getAttribute('aria-hidden')).toBe('true');
    expect(cover!.getAttribute('aria-busy')).toBe('true');
    expect(cover!.querySelector('[inert]')).not.toBeNull();
    expect(performance.getEntriesByName(SNAPSHOT_MARK)).toHaveLength(1);
  });

  it('keeps only how it looks: no labels, ids, links, pictures, typing or handlers', () => {
    page.saveStartSnapshot('owner-1');
    const html = page.keptSnapshot()!.html;

    expect(html).toContain('Buy milk');
    expect(html).toContain('placeholder="Add a task"');
    for (const gone of [
      'aria-label',
      'role=',
      'id=',
      'data-testid',
      'tabindex',
      'title=',
      'href',
      '<img',
      '<math',
      'src=',
      'url(',
      'half typed secret',
      'a draft',
      'onclick',
    ]) {
      expect(html, gone).not.toContain(gone);
    }
    // The CSS-in-JS rules it uses, and the page-wide ones; not others.
    const { css } = page.keptSnapshot()!;
    expect(css).toContain('.css-row1');
    expect(css).toContain('body');
    expect(css).not.toContain('.css-gone');
  });

  it("keeps the Today icon's day of the month, which its CSS draws (QA, 0.18.0-rc.2)", () => {
    document
      .getElementById('shell')!
      .insertAdjacentHTML(
        'beforeend',
        '<span class="css-row1" data-day="4" aria-hidden="true"></span>',
      );
    page.saveStartSnapshot('owner-1');
    expect(page.keptSnapshot()!.html).toContain('data-day="4"');
    document.body.innerHTML = `<script src="/boot-snapshot.js" data-build="${BUILD}"></script>`;

    expect(start()!.querySelector('[data-day="4"]')).not.toBeNull();
  });

  it('taps and keys on it reach nothing', () => {
    page.saveStartSnapshot('owner-1');
    const cover = start()!;
    const clicks = vi.fn();
    const keys = vi.fn();
    document.addEventListener('click', clicks);
    document.addEventListener('keydown', keys);

    cover
      .querySelector('li')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );

    expect(clicks).not.toHaveBeenCalled();
    expect(keys).not.toHaveBeenCalled();
    // Once the live screen is up, keys work again.
    page.dropStartSnapshot();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(keys).toHaveBeenCalledTimes(1);
    document.removeEventListener('click', clicks);
    document.removeEventListener('keydown', keys);
  });

  it('never shows a day late: a new day shows the start-up screen', () => {
    page.saveStartSnapshot('owner-1');
    vi.setSystemTime(new Date('2026-12-05T15:00:00Z'));

    expect(start()).toBeNull();
  });

  it.each([
    [
      'another build',
      () =>
        document.querySelector('script')!.setAttribute('data-build', '/assets/index-Zz99Yy88.js'),
    ],
    ['another view', () => window.history.replaceState(null, '', '/inbox')],
    ['another width', () => setWidth(800)],
    ['another language', () => localStorage.setItem('pecklist.language', 'de')],
    ['dark instead of light', () => localStorage.setItem('pecklist.themeMode', 'dark')],
  ])('does not show for %s', (_, change) => {
    page.saveStartSnapshot('owner-1');
    change();

    expect(start()).toBeNull();
  });

  it('shows for the root address, which opens on Today', () => {
    page.saveStartSnapshot('owner-1');
    window.history.replaceState(null, '', '/');

    expect(start()).not.toBeNull();
  });

  it('takes itself away after 4 s if the live screen is that slow', () => {
    page.saveStartSnapshot('owner-1');
    start();
    vi.advanceTimersByTime(4000);

    expect(document.getElementById(SNAPSHOT_ID)).toBeNull();
  });

  it('is not kept when turned off, and an old one does not show', () => {
    page.saveStartSnapshot('owner-1');
    localStorage.setItem(SNAPSHOT_OFF, '1');

    expect(start()).toBeNull();
    localStorage.removeItem(SNAPSHOT_STORAGE);
    expect(page.saveStartSnapshot('owner-1')).toBe(false);
  });

  it('a tab viewing the app as someone else neither keeps nor shows one', () => {
    page.saveStartSnapshot('owner-1');
    sessionStorage.setItem('pecklist.viewAs', '{"token":"t","username":"sam"}');

    expect(start()).toBeNull();
    localStorage.removeItem(SNAPSHOT_STORAGE);
    expect(page.saveStartSnapshot('owner-2')).toBe(false);
    expect(page.keptSnapshot()).toBeNull();
  });

  it.each([
    [
      'a dialog is open',
      () => document.body.insertAdjacentHTML('beforeend', '<div role="dialog">Edit</div>'),
    ],
    [
      'the details panel is open (notes)',
      () =>
        document.getElementById('shell')!.insertAdjacentHTML('beforeend', '<aside>Notes</aside>'),
    ],
    [
      'the page is scrolled',
      () => Object.defineProperty(window, 'scrollY', { value: 300, configurable: true }),
    ],
    ['no rows are drawn yet', () => performance.clearMarks()],
    ['there is no one signed in', () => undefined],
  ])('is not kept when %s', (what, change) => {
    change();

    expect(page.saveStartSnapshot(what === 'there is no one signed in' ? null : 'owner-1')).toBe(
      false,
    );
    expect(page.keptSnapshot()).toBeNull();
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  });

  it('is not kept past its size limit', () => {
    document
      .querySelector('li')!
      .insertAdjacentHTML('beforeend', `<span>${'x'.repeat(SNAPSHOT_MAX)}</span>`);

    expect(page.saveStartSnapshot('owner-1')).toBe(false);
    expect(localStorage.getItem(SNAPSHOT_STORAGE)).toBeNull();
  });

  it('is forgotten on clear, and this page keeps no other until it draws task rows again', () => {
    page.saveStartSnapshot('owner-1');
    localStorage.setItem('pecklist.supporterReminder.shownFor', 'owner-1');
    page.clearStartSnapshot();

    expect(start()).toBeNull();
    // Sign-out, user switch, Start over and account delete all clear here: whose workspace the
    // supporter reminder showed for goes too, so no one's id stays on a shared device (Security N1).
    expect(localStorage.getItem('pecklist.supporterReminder.shownFor')).toBeNull();
    // Between a sign-out's forget and the sign-in page, the emptied shell is not kept (Security N2).
    expect(page.saveStartSnapshot('owner-2')).toBe(false);
    expect(localStorage.getItem(SNAPSHOT_STORAGE)).toBeNull();
    // The workspace that replaced it draws its own rows (a first sign-in): kept again (QA, rc.2).
    page.noteRowsDrawn();
    expect(page.saveStartSnapshot('owner-2')).toBe(true);
  });

  it('a copy changed in storage shows only what a kept copy may hold (Security N1)', () => {
    page.saveStartSnapshot('owner-1');
    const kept = JSON.parse(localStorage.getItem(SNAPSHOT_STORAGE)!) as { html: string };
    kept.html =
      '<meta http-equiv="refresh" content="0;url=https://elsewhere.example">' +
      '<form action="https://elsewhere.example"><button>Go</button></form><input name="password" placeholder="Password">' +
      '<a href="https://elsewhere.example" class="css-row1" onclick="x()">Sign in again</a>' +
      '<img src="https://elsewhere.example/p.png">' +
      '<svg><animate attributeName="href" to="javascript:x()"></animate><use href="#a"></use></svg>' +
      '<span style="background:url(https://elsewhere.example/q.png)">pic</span>' +
      '<textarea>planted</textarea>';
    localStorage.setItem(SNAPSHOT_STORAGE, JSON.stringify(kept));

    const html = start()!.innerHTML;
    for (const gone of [
      '<meta',
      '<form',
      'href',
      'onclick',
      '<img',
      '<animate',
      '<use',
      'url(',
      'planted',
      'name=',
    ]) {
      expect(html, gone).not.toContain(gone);
    }
    // What a kept copy may hold stays: the look and the text.
    expect(html).toContain('class="css-row1"');
    expect(html).toContain('Sign in again');
    expect(html).toContain('placeholder="Password"');
  });

  it('public/boot-snapshot.js reads a copy with the same lists the app keeps it with', () => {
    const list = (name: string) =>
      new RegExp(`var ${name} =\\s*'([^']*)'`).exec(bootScript)?.[1] ??
      'missing in boot-snapshot.js';

    expect(list('KEPT').split(' ')).toEqual([...KEPT_ATTRIBUTES]);
    expect(list('DROPPED')).toBe(DROPPED_ELEMENTS);
  });
});
