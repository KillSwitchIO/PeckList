import { $, $$, browser, expect } from '@wdio/globals';

// Shared by the task drag specs: adding tasks, a list's own order, where rows are, and real
// pointer gestures (a mouse, or a finger held first as on a phone). XPath and CSS only.

/** Add tasks through the page's add field. */
export async function addTasks(titles: string[]) {
  const input = $("//textarea[starts-with(@placeholder, 'Add task')][not(@aria-hidden)]");
  for (const title of titles) {
    await input.click();
    await input.setValue(title);
    await browser.keys('Enter');
    await expect($(`//*[@aria-label='Open ${title}']`)).toBeExisting();
  }
}

/**
 * Wait until an element stands still: nothing moving on it, inside it, or around it. A menu grows
 * in from its button, so a click aimed at an item while it grows lands higher up once it has
 * grown, on the item above or a heading; on a busy machine that window is long enough to hit.
 * Animations elsewhere (the undo toast's countdown) and spinners that never stop don't count.
 */
export async function settled(element: WebdriverIO.Element) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (at) =>
          document.getAnimations().every((each) => {
            if (each.effect?.getTiming().iterations === Infinity) return true;
            const target = (each.effect as KeyframeEffect | null)?.target;
            return !target || !(target.contains(at) || at.contains(target));
          }),
        element as unknown as HTMLElement,
      ),
    { timeout: 5000, timeoutMsg: 'it never stopped moving' },
  );
}

/** The list's own order: no grouping (the rows are one zone for the list). */
export async function ownOrder() {
  await $("//button[@aria-label='View options']").click();
  // A click while the menu still grows picks Tag, or a heading: then the list stays grouped.
  const none = await $("//*[@role='menuitem'][normalize-space()='None']");
  await none.waitForDisplayed();
  await settled(none);
  await none.click();
  // The menu's backdrop takes pointer presses until it has faded out.
  await $("//*[@role='menu']").waitForExist({ reverse: true });
  await expect($('[data-drag-zone][data-list]')).toBeDisplayed();
}

export const row = (title: string) =>
  $(`//*[@aria-label='Open ${title}']/ancestor::*[@data-drag-row][1]`);

/** The rows in order, two spaces of indent per subtask level. */
export async function rowTitles(): Promise<string[]> {
  const rows = await $$('[data-drag-row]');
  const titles: string[] = [];
  for (const each of rows) {
    const label = await each.$("[aria-label^='Open ']").getAttribute('aria-label');
    titles.push(
      `${'  '.repeat(Number(await each.getAttribute('data-depth')))}${(label ?? '').replace(/^Open /, '')}`,
    );
  }
  return titles;
}

/** Wait for the rows to read `expected`. */
export async function rowsBecome(expected: string[], what: string) {
  await browser.waitUntil(
    async () => JSON.stringify(await rowTitles()) === JSON.stringify(expected),
    { timeout: 5000, timeoutMsg: `${what}: ${JSON.stringify(await rowTitles())}` },
  );
}

/** Make a task the subtask of the one above, from the keyboard (Alt+Right). */
export async function indent(title: string) {
  const button = await $(`//*[@aria-label='Open ${title}']`);
  await browser.execute((el) => (el as unknown as HTMLElement).focus(), button);
  // Alt held, Right pressed; the modifier is let go at the end.
  await browser.keys(['Alt', 'ArrowRight']);
  await expect(row(title)).toHaveAttribute('data-depth', '1');
}

export interface Box {
  top: number;
  bottom: number;
  height: number;
  /** Where a press takes the row: on its title (a subtask's checkbox sits further right) */
  x: number;
}

/** Where a task's row is on screen now (viewport pixels). */
export async function box(title: string): Promise<Box> {
  await settled(await row(title));
  return browser.execute((name) => {
    const row = document.querySelector(`[aria-label="Open ${name}"]`)!.closest('[data-drag-row]')!;
    const el = row.getBoundingClientRect();
    const title = row.querySelector('[data-row-title]')!.getBoundingClientRect();
    return { top: el.top, bottom: el.bottom, height: el.height, x: Math.round(title.left + 8) };
  }, title);
}

export type Input = 'mouse' | 'touch';

/**
 * Press on a task's row (a finger holds a moment first, as a phone needs), then travel through
 * `path` in steps; drags start after a few pixels. Points are viewport pixels. With `keepDown`
 * the pointer stays pressed for a later `travel` and `release`.
 */
export async function press(title: string, input: Input) {
  const at = await box(title);
  const start = { x: at.x, y: Math.round(at.top + at.height / 2) };
  await pointer(input)
    .move({ x: start.x, y: start.y })
    .down()
    .pause(input === 'touch' ? 700 : 50)
    .perform(true);
  return start;
}

/** Move a pressed pointer from `from` through `path`, a few steps to each point. */
export async function travel(
  input: Input,
  from: { x: number; y: number },
  path: { x: number; y: number }[],
  pause = 100,
) {
  const action = pointer(input);
  let at = from;
  for (const point of path) {
    for (let i = 1; i <= 6; i += 1) {
      action.move({
        x: Math.round(at.x + ((point.x - at.x) * i) / 6),
        y: Math.round(at.y + ((point.y - at.y) * i) / 6),
        duration: 30,
      });
    }
    at = point;
  }
  await action.pause(pause).perform(true);
  return at;
}

export async function release(input: Input) {
  await pointer(input).up().perform(true);
  await browser.releaseActions();
}

/** One whole drag: press `title`, travel through `path`, let go. */
export async function drag(title: string, path: { x: number; y: number }[], input: Input) {
  const start = await press(title, input);
  // A few pixels first: the drag starts, its task lifts out and its place stays open.
  const begun = await travel(input, start, [{ x: start.x, y: start.y + 8 }]);
  await travel(input, begun, path);
  await release(input);
}

function pointer(input: Input) {
  return browser.action('pointer', { id: `drag-${input}`, parameters: { pointerType: input } });
}
