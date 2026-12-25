import { $, browser, expect } from '@wdio/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { store, type Document } from './storage';

// Plan C (Ben, 2026-12-04): a start shows the last-seen first screen from a copy the app kept
// (web/src/app/startup/startSnapshot.ts, public/boot-snapshot.js) while the live one loads. The
// copy must sit exactly where the live screen comes, so the swap moves nothing, and must be gone
// once the live rows are drawn. The other specs turn it off (wdio.conf.ts); this one turns it on.

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '../../schema/fixtures/migrations');
const current = Math.max(
  ...readdirSync(fixtures).map((name) => Number(/^(\d+)-expected\.json$/.exec(name)?.[1] ?? 0)),
);
const workspace = () =>
  JSON.parse(readFileSync(join(fixtures, `${current}-expected.json`), 'utf8')) as Document;
const task = (title: string) => $(`//*[@aria-label='Open ${title}']`);

/** What the page saw at the swap (set by the init script below). */
interface Seen {
  shown: boolean;
  /** The copy came on screen before the live rows. */
  first: boolean;
  /** Titles in the copy, those also in the live screen, and the most any moved (px). */
  titles: number;
  matched: number;
  moved: number;
  movedTitle: string;
}

describe('the last-seen first screen (Plan C)', () => {
  it('shows at the next start, exactly where the live screen comes, then goes', async () => {
    await browser.setWindowSize(412, 915);
    await browser.url('/today');
    await expect($("//h1[normalize-space()='Today']")).toBeDisplayed();
    await browser.execute(() => localStorage.removeItem('pecklist.startSnapshot.off'));
    await store(workspace(), 'records', 80, 40);

    // A start with no copy yet: the app keeps one once it has settled.
    await browser.url('/today');
    await expect(task('Task 1')).toBeDisplayed();
    await browser.waitUntil(
      () => browser.execute(() => localStorage.getItem('pecklist.startSnapshot') !== null),
      { timeout: 20_000, timeoutMsg: 'the app kept no copy of its first screen' },
    );

    // The next start: where each title is in the copy, and in the live screen at the swap.
    const watching = await browser.addInitScript(() => {
      const page = window as unknown as { seen: Seen };
      page.seen = { shown: false, first: false, titles: 0, matched: 0, moved: 0, movedTitle: '' };
      let inCopy: Map<string, DOMRect> | null = null;
      const titles = (scope: Element) => {
        const found = new Map<string, DOMRect>();
        for (const element of Array.from(scope.querySelectorAll('*'))) {
          const text = element.childNodes.length === 1 ? element.textContent?.trim() : '';
          if (text && /^Task \d+$/.test(text) && !found.has(text)) {
            const box = element.getBoundingClientRect();
            if (box.height > 0 && box.top < window.innerHeight) found.set(text, box);
          }
        }
        return found;
      };
      new MutationObserver(() => {
        const copy = document.getElementById('pl-snapshot');
        if (copy && !inCopy) {
          inCopy = titles(copy);
          page.seen.shown = true;
          page.seen.first = performance.getEntriesByName('pecklist:rows').length === 0;
          page.seen.titles = inCopy.size;
        } else if (!copy && inCopy && page.seen.matched === 0) {
          const live = titles(document.getElementById('root')!);
          for (const [text, box] of inCopy) {
            const now = live.get(text);
            if (!now) continue;
            page.seen.matched += 1;
            const moved = Math.max(Math.abs(now.top - box.top), Math.abs(now.left - box.left));
            if (moved > page.seen.moved) {
              page.seen.moved = moved;
              page.seen.movedTitle = text;
            }
          }
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await browser.url('/today');
    await expect(task('Task 1')).toBeDisplayed();
    const seen = await browser.execute(() => (window as unknown as { seen: Seen }).seen);
    await watching.remove();
    await browser.execute(() => localStorage.setItem('pecklist.startSnapshot.off', '1'));
    await browser.setWindowSize(1400, 900);

    expect(seen.shown).toBe(true);
    expect(seen.first).toBe(true);
    // A screen of rows (about 20 fit), and each where the live one came.
    expect(seen.titles).toBeGreaterThanOrEqual(10);
    expect(seen.matched).toBe(seen.titles);
    if (seen.moved > 1) {
      throw new Error(`"${seen.movedTitle}" moved ${seen.moved.toFixed(1)} px at the swap`);
    }
    expect(await $('#pl-snapshot').isExisting()).toBe(false);
  });

  it("stamps the page with the app's build, which a copy is kept for", async () => {
    await browser.url('/today');
    const html = await browser.execute(() => fetch('/today').then((answer) => answer.text()));
    const entry = /<script type="module" crossorigin src="([^"]+)"/.exec(html)?.[1];
    expect(entry).toBeTruthy();
    expect(html).toContain(`<script src="/boot-snapshot.js" data-build="${entry}"></script>`);
    // Fetched with boot.js, ahead of the app's preloads (when the build has any) and its script.
    const preload = html.indexOf('rel="modulepreload"');
    const fetched = html.indexOf('href="/boot-snapshot.js"');
    expect(fetched).toBeGreaterThan(-1);
    if (preload >= 0) expect(fetched).toBeLessThan(preload);
    expect(fetched).toBeLessThan(html.indexOf('type="module"'));
  });
});
