import { $, browser, expect } from '@wdio/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { store, type Document } from './storage';

// PL-149: the workspace is already on the device, so the app opens straight to it. A spinner shows
// only once the page has been open a second and is still waiting (LoadingScreen), and leaves a
// mark in the page's performance timeline when it does: none here. A start that waits on the
// network, a language's catalog or anything else slow before the lists brings the spinner back.
//
// PL-149 round 2: what a start costs then is the rows it puts on the page. Each row read the
// device's time zone afresh and mounted its closed menu and date sheets, which made a long Today
// take 2 s on a phone. The second check counts the time zone reads each shown row adds to a start
// (rowPopups.ui.test.tsx pins the popups). A runner's speed varies too much to time rows against a
// budget: CI's ran 4x slower than a desk's, and both fixed and unfixed rows overlapped there.

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '../../schema/fixtures/migrations');
// The newest migration's output is a workspace in the app's own schema.
const current = Math.max(
  ...readdirSync(fixtures).map((name) => Number(/^(\d+)-expected\.json$/.exec(name)?.[1] ?? 0)),
);
const SPINNER_MARK = 'pecklist:spinner';
/** web/src/app/tasks/rowsMark.ts: the first rows are on the page. */
const ROWS_MARK = 'pecklist:rows';
const TASKS = 500;
/** Rows a list puts on the page at first (web/src/app/views/useReveal.tsx), the rest as it scrolls. */
const FIRST_ROWS = 60;
/** At least the rows that fit on a 915 px phone come in the first rows (web/src/app/tasks/TaskTree.tsx). */
const ON_SCREEN = 20;
/**
 * Time zone reads one more row on Today may add to a start. Each row read it afresh in 0.15.0 (one
 * or more per row); deviceTimeZone() keeps it a second, so a start reads it a few times in all.
 */
const ZONE_READS_PER_ROW = 0.2;

/** The newest fixture's workspace: its first task is copied for the many (store). */
const workspace = () =>
  JSON.parse(readFileSync(join(fixtures, `${current}-expected.json`), 'utf8')) as Document;

const task = (title: string) => $(`//*[@aria-label='Open ${title}']`);

describe('opening the app (PL-149)', () => {
  it(`shows ${TASKS} stored tasks without a spinner first`, async function () {
    // A busy runner can be slow now and then (two browsers start at once, Firefox the slower);
    // a start that waits on something slow is slow every time, and fails each try.
    this.retries(2);
    await browser.url('/all');
    await expect($("//h1[normalize-space()='All']")).toBeDisplayed();
    await store(workspace(), 'records', TASKS);

    await browser.url('/all');
    await expect(task('Task 1')).toBeDisplayed();
    const seen = await browser.execute((mark) => {
      const page = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
      return {
        spinners: performance.getEntriesByName(mark).length,
        timing: `page loaded at ${Math.round(page.loadEventEnd)} ms`,
      };
    }, SPINNER_MARK);
    if (seen.spinners > 0) throw new Error(`the spinner showed (${seen.timing})`);
  });

  it("shows PeckList in the page's own HTML, before the app's code runs", async () => {
    await browser.url('/all');
    const html = await browser.execute(() => fetch('/today').then((answer) => answer.text()));
    // web/src/app/layout/bootScreen.ts, written in by web/vite.config.ts; boot.js picks the theme.
    expect(html).toContain('<div class="pl-boot"');
    expect(html).toContain('<script src="/boot.js"></script>');
    // Ahead of the app's script and its preloads, which boot.js would otherwise queue behind.
    // (A build may have no preloads: Vite 8.4 puts what the entry needs into the entry itself.)
    const preload = html.indexOf('rel="modulepreload"');
    if (preload >= 0) expect(html.indexOf('/boot.js')).toBeLessThan(preload);
    expect(html.indexOf('/boot.js')).toBeLessThan(html.indexOf('type="module"'));
    // The app's first render takes its place: left behind, it would cover the app.
    await expect($("//h1[normalize-space()='All']")).toBeDisplayed();
    expect(await browser.execute(() => document.querySelectorAll('.pl-boot').length)).toBe(0);
  });

  it('opens a long Today without reading the time zone for each row', async () => {
    // A phone, where each row's closed date sheets are bottom sheets.
    await browser.setWindowSize(412, 915);
    // Counts the device time zone reads (Intl's resolvedOptions) until the first rows are on the page,
    // and those rows: the first screen of them, the rest straight after.
    const counting = await browser.addInitScript((mark: string) => {
      const page = window as unknown as {
        zoneReads: number;
        zoneReadsAtRows?: number;
        rowsAtRows?: number;
      };
      page.zoneReads = 0;
      const resolved = Intl.DateTimeFormat.prototype.resolvedOptions;
      Intl.DateTimeFormat.prototype.resolvedOptions = function (this: Intl.DateTimeFormat) {
        page.zoneReads += 1;
        return resolved.call(this);
      };
      const marked = performance.mark.bind(performance);
      performance.mark = (name: string, options?: PerformanceMarkOptions) => {
        if (name === mark) {
          page.zoneReadsAtRows = page.zoneReads;
          page.rowsAtRows = document.querySelectorAll('[aria-label^="Open Task "]').length;
        }
        return marked(name, options);
      };
    }, ROWS_MARK);
    await browser.url('/today');
    await expect($("//h1[normalize-space()='Today']")).toBeDisplayed();
    /** Opens Today with `today` tasks on it: the reads, time and rows of its first rows, and all its rows. */
    const open = async (today: number) => {
      await store(workspace(), 'records', TASKS, today);
      await browser.url('/today');
      await expect(task('Task 1')).toBeDisplayed();
      const shown = () =>
        browser.execute(() => document.querySelectorAll('[aria-label^="Open Task "]').length);
      await browser.waitUntil(async () => (await shown()) === Math.min(today, FIRST_ROWS), {
        timeoutMsg: `Today did not show ${Math.min(today, FIRST_ROWS)} rows`,
      });
      return browser.execute((mark) => {
        const page = window as unknown as { zoneReadsAtRows?: number; rowsAtRows?: number };
        return {
          reads: page.zoneReadsAtRows ?? Number.NaN,
          at: performance.getEntriesByName(mark)[0]?.startTime ?? Number.NaN,
          rows: page.rowsAtRows ?? Number.NaN,
          all: document.querySelectorAll('[aria-label^="Open Task "]').length,
        };
      }, ROWS_MARK);
    };
    const one = await open(1);
    // A screen of them in the first rows, which the mark times and counts.
    const many = await open(FIRST_ROWS);
    await counting.remove();
    await browser.setWindowSize(1400, 900);
    expect(many.all).toBe(FIRST_ROWS);
    expect(one.rows).toBe(1);
    expect(many.rows).toBeGreaterThanOrEqual(ON_SCREEN);
    const added = many.rows - one.rows;
    const perRow = (many.reads - one.reads) / added;
    // The time only for the log: see the top of this file.
    console.log(
      `first paint: ${perRow.toFixed(2)} zone reads per row (${many.reads} for ${many.rows} rows, ${one.reads} for 1);` +
        ` ${((many.at - one.at) / added).toFixed(2)} ms per row (${Math.round(many.at)} ms, ${Math.round(one.at)} ms)`,
    );
    // A known positive: the page reads the zone at least once before its rows.
    expect(one.reads).toBeGreaterThan(0);
    if (!(perRow <= ZONE_READS_PER_ROW)) {
      throw new Error(
        `each row reads the time zone ${perRow.toFixed(2)} times (${many.reads} for ${many.rows} rows, ${one.reads} for 1)`,
      );
    }
  });
});
