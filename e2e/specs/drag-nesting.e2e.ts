import { $, browser, expect } from '@wdio/globals';
import { store } from './storage';
import {
  addTasks,
  box,
  drag,
  indent,
  ownOrder,
  press,
  release,
  rowsBecome,
  rowTitles,
  travel,
  type Input,
} from './taskDrag';

// Real drags into and out of subtasks, in real browsers (PL-014). 0.18.0 shipped with neither
// working (Ben: "I can not drag into sub tasks or a subtask out of the parent"): over the middle
// of a task the gap closed and the rows slid up under a still pointer, which only a real layout
// shows. With a mouse: the browsers' drivers send no touch events as a phone does, so the finger's
// path is pinned in drag.ui.test.tsx and groupDrag.ui.test.tsx (touch events and pointer events).

const undo = () => $("//*[@aria-label='Undo']");

const input: Input = 'mouse';

describe('dragging into and out of subtasks', () => {
  beforeEach(async () => {
    await store(null);
    await browser.url('/inbox');
  });

  it('pulled right under the task above, it nests, and Undo shows', async () => {
    await addTasks(['Wash', 'Dry', 'Fold']);
    await ownOrder();
    const dry = await box('Dry');
    await drag('Dry', [{ x: dry.x + 48, y: dry.top + dry.height / 2 + 4 }], input);
    await rowsBecome(['Wash', '  Dry', 'Fold'], 'Dry never nested under Wash');
    await expect(undo()).toBeDisplayed();
  });

  it('dropped onto the middle of a task below, it becomes its subtask', async () => {
    await addTasks(['Wash', 'Dry', 'Fold']);
    await ownOrder();
    const wash = await box('Wash');
    const fold = await box('Fold');
    const x = wash.x;
    const middle = fold.top + fold.height / 2;
    // Onto Fold's middle, then a hand's tremble: Fold stays the one outlined.
    await drag(
      'Wash',
      [
        { x, y: middle },
        { x, y: middle + 2 },
      ],
      input,
    );
    await rowsBecome(['Dry', 'Fold', '  Wash'], 'Wash never nested under Fold');
  });

  it('a subtask pulled left comes out of its parent', async () => {
    await addTasks(['Wash', 'Dry', 'Fold']);
    await ownOrder();
    await indent('Dry');
    const dry = await box('Dry');
    await drag('Dry', [{ x: dry.x - 48, y: dry.top + dry.height / 2 + 4 }], input);
    await rowsBecome(['Wash', 'Dry', 'Fold'], 'Dry never came out of Wash');
  });

  it('a subtask dragged over a task and out lands between the two aimed at', async () => {
    await addTasks(['Wash', 'Dry', 'Fold', 'Tidy']);
    await ownOrder();
    await indent('Dry');
    const dry = await box('Dry');
    const fold = await box('Fold');
    const tidy = await box('Tidy');
    const x = dry.x;
    await drag(
      'Dry',
      [
        { x, y: fold.top + fold.height / 2 },
        { x: x - 48, y: tidy.top + 3 },
      ],
      input,
    );
    await rowsBecome(['Wash', 'Fold', 'Dry', 'Tidy'], 'Dry never landed between Fold and Tidy');
  });

  it('a subtask dragged under another task becomes its subtask', async () => {
    await addTasks(['Wash', 'Dry', 'Fold', 'Iron']);
    await ownOrder();
    await indent('Dry');
    await indent('Iron');
    const dry = await box('Dry');
    const iron = await box('Iron');
    await drag('Dry', [{ x: dry.x, y: iron.bottom - 4 }], input);
    await rowsBecome(['Wash', 'Fold', '  Iron', '  Dry'], 'Dry never moved under Fold');
  });

  it("a task's subtasks move with it", async () => {
    await addTasks(['Wash', 'Dry', 'Fold']);
    await ownOrder();
    await indent('Dry');
    const wash = await box('Wash');
    const fold = await box('Fold');
    // Well under the last row: the end of the list.
    await drag('Wash', [{ x: wash.x, y: fold.bottom + 30 }], input);
    await rowsBecome(['Fold', 'Wash', '  Dry'], 'Wash and Dry never moved together');
  });

  it('let go on Cancel, where Undo shows, changes nothing and shows no Undo', async () => {
    await addTasks(['Wash', 'Dry', 'Fold']);
    await ownOrder();
    const fold = await box('Fold');
    const start = await press('Wash', input);
    let at = await travel(input, start, [{ x: start.x, y: start.y + 8 }]);
    at = await travel(input, at, [{ x: start.x, y: fold.top + 3 }]);
    const cancel = await browser.execute(() => {
      const circle = document.querySelector('[data-testid="drag-cancel"]')!.getBoundingClientRect();
      return { x: circle.left + circle.width / 2, y: circle.top + circle.height / 2 };
    });
    await travel(input, at, [{ x: Math.round(cancel.x), y: Math.round(cancel.y) }]);
    await expect($('[data-testid="drag-cancel"]')).toHaveAttribute('data-hot', 'true');
    await release(input);
    await expect($('[data-testid="drag-cancel"]')).not.toBeExisting();
    await expect(await rowTitles()).toEqual(['Wash', 'Dry', 'Fold']);
    await expect(undo()).not.toBeExisting();
  });

  it('held at the bottom edge, the page scrolls on and the task lands at the gap', async () => {
    const titles = Array.from({ length: 28 }, (_, i) => `Row ${i + 1}`);
    await addTasks(titles);
    await ownOrder();
    const firstTop = async () => (await box('Row 2')).top;
    const before = await firstTop();
    const bottom = await browser.execute(() => window.innerHeight);
    const start = await press('Row 1', input);
    let at = await travel(input, start, [{ x: start.x, y: start.y + 8 }]);
    at = await travel(input, at, [{ x: start.x, y: bottom - 12 }], 1500);
    at = await travel(input, at, [{ x: start.x, y: bottom - 160 }], 300);
    // Onto the upper edge of the row there (its middle would nest the task under it).
    const edge = await browser.execute(
      (x, y) => {
        const under = document.elementFromPoint(x, y)?.closest('[data-drag-row]');
        return under ? under.getBoundingClientRect().top + 3 : y;
      },
      at.x,
      at.y,
    );
    await travel(input, at, [{ x: start.x, y: Math.round(edge) }], 300);
    const scrolled = before - (await firstTop());
    // The row the gap opened above (or under, at the end of the list).
    const gap = await browser.execute(() => {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-drag-row]')];
      const above = rows.find((each) => each.style.paddingTop);
      const below = rows.find((each) => each.style.paddingBottom);
      const name = (each?: HTMLElement) =>
        each?.querySelector('[aria-label^="Open "]')?.getAttribute('aria-label')?.slice(5) ?? null;
      return { above: name(above), below: name(below) };
    });
    await release(input);
    expect(scrolled).toBeGreaterThan(100);
    expect(gap.above ?? gap.below).not.toBeNull();
    await browser.waitUntil(async () => (await rowTitles())[0] !== 'Row 1', {
      timeout: 5000,
      timeoutMsg: 'Row 1 never moved',
    });
    const rows = await rowTitles();
    if (gap.above) expect(rows[rows.indexOf(gap.above) - 1]).toBe('Row 1');
    else expect(rows[rows.indexOf(gap.below!) + 1]).toBe('Row 1');
  });
});
