import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, localTimeZone, shiftMonths, todayIn } from '../../core/dates.ts';
import { inboxList } from '../../core/lists.ts';
import { createTask, setTaskStatus, updateTask } from '../../core/tasks.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';
import { monthTop, SPAN_YEARS, yearLayout } from './yearLayout.ts';

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  mockViewport('desktop');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * Today as a day in the middle of a month (Wednesday 11 March 2026, noon), the clock still going.
 * For a test that expects the month view to be looking at today's month: near a month's end it
 * looks at the next one, and Days then starts there (failed on 2026-11-29).
 */
function midMonth() {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 2, 11, 12, 0));
}

async function calendarWith(path = '/calendar') {
  const store = testStore();
  await store.getState().init();
  const zone = localTimeZone();
  const today = todayIn(zone, Date.now());
  let dentist = '';
  let standup = '';
  store.getState().apply((ctx, ws) => {
    const inbox = inboxList(ws).id;
    const made = createTask(ctx, ws, {
      title: 'Dentist',
      listId: inbox,
      schedule: { start: today, end: null, allDay: true, timeZone: zone },
      due: { at: today, allDay: true, timeZone: zone },
    });
    dentist = made.task.id;
    const timed = createTask(ctx, made.workspace, {
      title: 'Standup',
      listId: inbox,
      schedule: {
        start: `${today}T09:00`,
        end: `${today}T10:00`,
        allDay: false,
        timeZone: zone,
      },
    });
    standup = timed.task.id;
    return createTask(ctx, timed.workspace, { title: 'Someday', listId: inbox }).workspace;
  });
  await store.getState().flush();
  await renderApp(path, store);
  const task = (id: string) =>
    store.getState().workspace!.entities.tasks.find((each) => each.id === id)!;
  return { store, today, zone, task, dentist, standup };
}

/** Point the browser's hit test at an element (jsdom has no layout). */
function pointAt(element: Element | null) {
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(element);
}

describe('calendar', () => {
  it('lists tasks and due flags in the month, and unscheduled ones to drag in', async () => {
    const { today } = await calendarWith();
    const month = await screen.findByRole('grid', { name: 'Month' });
    const day = within(month).getByRole('gridcell', { name: 'Today' });
    expect(within(day).getByRole('button', { name: 'Dentist' })).toBeInTheDocument();
    expect(within(day).getByRole('button', { name: /Standup$/ })).toBeInTheDocument();
    expect(within(day).getByRole('button', { name: 'Due: Dentist' })).toBeInTheDocument();
    expect(day).toHaveAttribute('data-cal-day', today);
    // Unscheduled is hidden at first; its button shows it, and the choice is remembered.
    expect(screen.queryByRole('list', { name: 'Unscheduled' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Unscheduled' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const waiting = screen.getByRole('list', { name: 'Unscheduled' });
    expect(within(waiting).getByRole('listitem')).toHaveTextContent('Someday');
    expect(JSON.parse(localStorage.getItem('pecklist.calendar') ?? '{}')).toMatchObject({
      unscheduled: true,
    });
    await userEvent.click(toggle);
    expect(screen.queryByRole('list', { name: 'Unscheduled' })).toBeNull();
  });

  it('shows what was done on days gone by, but not from today on (Ben, 2026-11-02)', async () => {
    // A fixed clock: a run across midnight saw the app's day and this test's differ.
    midMonth();
    const { store, today, zone } = await calendarWith();
    const yesterday = addDays(today, -1);
    act(() =>
      store.getState().apply((ctx, ws) => {
        const inbox = inboxList(ws).id;
        const past = createTask(ctx, ws, {
          title: 'Paid rent',
          listId: inbox,
          schedule: { start: yesterday, end: null, allDay: true, timeZone: zone },
        });
        const now = createTask(ctx, past.workspace, {
          title: 'Took vitamins',
          listId: inbox,
          schedule: { start: today, end: null, allDay: true, timeZone: zone },
        });
        return setTaskStatus(
          ctx,
          setTaskStatus(ctx, now.workspace, past.task.id, 'done'),
          now.task.id,
          'done',
        );
      }),
    );
    const month = await screen.findByRole('grid', { name: 'Month' });
    await waitFor(() =>
      expect(within(month).getByRole('button', { name: 'Paid rent' })).toBeInTheDocument(),
    );
    expect(
      within(month).getByRole('button', { name: 'Paid rent' }).closest('[data-cal-day]'),
    ).toHaveAttribute('data-cal-day', yesterday);
    expect(within(month).queryByRole('button', { name: 'Took vitamins' })).toBeNull();
  });

  it('switches to Days, shows as many as the slider says, remembers, and pages by them', async () => {
    midMonth();
    await calendarWith();
    const modes = await screen.findByRole('group', { name: 'Calendar view' });
    await userEvent.click(within(modes).getByRole('button', { name: 'Days' }));
    const dial = screen.getByRole('slider', { name: 'Days shown' });
    expect(dial).toHaveAttribute('aria-valuenow', '7');
    expect(
      screen
        .getAllByRole('group', { name: /./ })
        .filter((each) => each.hasAttribute('data-cal-slots')),
    ).toHaveLength(7);
    dial.focus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(dial).toHaveAttribute('aria-valuenow', '3');
    expect(
      screen
        .getAllByRole('group', { name: /./ })
        .filter((each) => each.hasAttribute('data-cal-slots')),
    ).toHaveLength(3);
    expect(JSON.parse(localStorage.getItem('pecklist.calendar')!)).toMatchObject({
      mode: 'days',
      days: 3,
    });
    const title = screen.getByRole('heading', { level: 2 }).textContent;
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('heading', { level: 2 }).textContent).not.toBe(title);
    await userEvent.click(screen.getByRole('button', { name: 'Go to today' }));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(title);
  });

  // R-FB-71: the title picks a date, with the same month picker as Upcoming.
  it('goes to a date picked from the title', async () => {
    await calendarWith();
    const heading = () => screen.getByRole('heading', { level: 2 }).textContent;
    const before = heading();
    await userEvent.click(screen.getByRole('button', { name: /: pick a date$/ }));
    const picker = await screen.findByRole('presentation');
    const grid = within(picker).getByRole('grid');
    // A day four months on: the calendar goes there.
    for (let i = 0; i < 4; i += 1) {
      await userEvent.click(within(picker).getAllByRole('button', { name: /next/i })[0]!);
    }
    await userEvent.click(within(within(picker).getByRole('grid')).getAllByRole('gridcell')[15]!);
    await waitFor(() => expect(screen.queryByRole('presentation')).toBeNull());
    expect(heading()).not.toBe(before);
    expect(grid).not.toBeInTheDocument();
  });

  it('picks days on a dial: hold, run round it, and the columns follow before letting go', async () => {
    await calendarWith();
    const modes = await screen.findByRole('group', { name: 'Calendar view' });
    await userEvent.click(within(modes).getByRole('button', { name: 'Days' }));
    const dial = screen.getByRole('slider', { name: 'Days shown' });
    const columns = () =>
      screen
        .getAllByRole('group', { name: /./ })
        .filter((each) => each.hasAttribute('data-cal-slots')).length;
    // The button sits at 0,0 here, so the open dial is kept on screen with its middle at 132,132:
    // 1 is down and left of the middle, 14 down and right.
    const touch = { pointerType: 'touch', pointerId: 7 };
    fireEvent.pointerDown(dial, { clientX: 0, clientY: 0, button: 0, ...touch });
    expect(dial).toHaveAttribute('aria-expanded', 'true');
    fireEvent.pointerMove(window, { clientX: 66, clientY: 198, ...touch });
    expect(dial).toHaveAttribute('aria-valuenow', '1');
    expect(columns()).toBe(1);
    fireEvent.pointerMove(window, { clientX: 198, clientY: 198, ...touch });
    expect(columns()).toBe(14);
    fireEvent.pointerUp(window, { clientX: 198, clientY: 198, ...touch });
    expect(dial).toHaveAttribute('aria-expanded', 'false');
    expect(dial).toHaveAttribute('aria-valuenow', '14');
    expect(JSON.parse(localStorage.getItem('pecklist.calendar')!)).toMatchObject({ days: 14 });

    // A tap leaves it open to tap a number.
    fireEvent.pointerDown(dial, { clientX: 0, clientY: 0, button: 0, ...touch });
    fireEvent.pointerUp(window, { clientX: 0, clientY: 0, ...touch });
    expect(dial).toHaveAttribute('aria-expanded', 'true');
    const dialog = document.querySelector('[data-number-dial]')!;
    fireEvent.pointerDown(dialog, { clientX: 66, clientY: 198, button: 0, ...touch, pointerId: 8 });
    fireEvent.pointerUp(window, { clientX: 66, clientY: 198, ...touch, pointerId: 8 });
    expect(dial).toHaveAttribute('aria-valuenow', '1');
    expect(dial).toHaveAttribute('aria-expanded', 'false');
  });

  it('takes the old Week and Day choices over as Days', async () => {
    localStorage.setItem('pecklist.calendar.mode', 'week');
    await calendarWith();
    expect(await screen.findByRole('slider', { name: 'Days shown' })).toHaveAttribute(
      'aria-valuenow',
      '7',
    );
  });

  it('opens a task from the month, and a day to add to it', async () => {
    const { store, today } = await calendarWith();
    const month = await screen.findByRole('grid', { name: 'Month' });
    const day = within(month).getByRole('gridcell', { name: 'Today' });
    await userEvent.click(within(day).getByRole('button', { name: 'Open Today' }));
    const popup = await screen.findByRole('dialog');
    expect(within(popup).getByRole('button', { name: 'Dentist' })).toBeInTheDocument();
    await userEvent.type(
      within(popup).getByRole('textbox', { name: 'Add a task to this day' }),
      'Pick up cake{Enter}',
    );
    const cake = store
      .getState()
      .workspace!.entities.tasks.find((each) => each.title === 'Pick up cake');
    expect(cake?.schedule).toMatchObject({ start: today, allDay: true });
    await userEvent.click(within(popup).getByRole('button', { name: 'Dentist' }));
    expect(await screen.findByRole('textbox', { name: /title/i })).toHaveValue('Dentist');
  });

  /** A phone's Month, a change to undo, and Undo resting bottom left over today's cell. */
  async function phoneMonthWithUndo() {
    mockViewport('phone');
    const { store, dentist } = await calendarWith();
    const month = await screen.findByRole('grid', { name: 'Month' });
    const day = within(month).getByRole('gridcell', { name: 'Today' });
    // jsdom has no layout: say where Undo rests.
    const measure = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.querySelector(':scope > [aria-label="Undo"]')
        ? new DOMRect(16, 700, 48, 48)
        : measure.call(this);
    });
    act(() =>
      store
        .getState()
        .apply((ctx, ws) => updateTask(ctx, ws, dentist, { title: 'Dentist at 3' }), 'Renamed'),
    );
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    const tap = (clientX: number, pointerId: number) => {
      fireEvent.pointerDown(day, { clientX, clientY: 720, button: 0, pointerId });
      fireEvent.pointerUp(window, { clientX, clientY: 720, pointerId });
      fireEvent.click(day, { clientX, clientY: 720 });
    };
    return { tap };
  }

  it('lets a late tap at Undo fall, rather than open the Month day under it (phones)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { tap } = await phoneMonthWithUndo();
      act(() => vi.advanceTimersByTime(6000));
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
      // Just after it goes, a tap where it was opens nothing.
      tap(30, 3);
      expect(screen.queryByRole('dialog')).toBeNull();
      // Half a second on, the same tap opens the day.
      act(() => vi.advanceTimersByTime(500));
      tap(30, 4);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    } finally {
      // jsdom draws on a timer of its own, and one set under the faked clock never fires once the
      // real one is back: the tests after this one would get no animation frame. So the page goes
      // first, and what it left pending is run out.
      cleanup();
      act(() => {
        vi.runOnlyPendingTimers();
      });
      vi.useRealTimers();
    }
  });

  it('opens the Month day at once for a tap beside where Undo was (phones)', async () => {
    const { tap } = await phoneMonthWithUndo();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    tap(100, 5);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('adds a task at a tapped time in Days', async () => {
    localStorage.setItem(
      'pecklist.calendar',
      JSON.stringify({ mode: 'days', days: 1, hourHeight: 48 }),
    );
    const { store, today } = await calendarWith();
    const column = (await screen.findAllByRole('group')).find(
      (each) => each.getAttribute('data-cal-slots') === today,
    )!;
    expect(within(column).getByRole('button', { name: /Standup/ })).toBeInTheDocument();
    // 14:00 is 14 hours of 48 px down the column (its top is 0 without layout).
    fireEvent.pointerDown(column, { clientX: 10, clientY: 14 * 48 + 5, button: 0 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 14 * 48 + 5 });
    const popup = await screen.findByRole('dialog');
    await userEvent.type(
      within(popup).getByRole('textbox', { name: /Add a task at/ }),
      'Call Kim{Enter}',
    );
    const call = store
      .getState()
      .workspace!.entities.tasks.find((each) => each.title === 'Call Kim');
    expect(call?.schedule).toMatchObject({ start: `${today}T14:00`, allDay: false });
  });

  it('forgets a press on an empty time that the browser took over as a scroll', async () => {
    // 2026-12-24 review: the press waited for a pointerup that never comes after a pointercancel,
    // so a later tap at the same height, by any finger, added a task at the old place.
    localStorage.setItem(
      'pecklist.calendar',
      JSON.stringify({ mode: 'days', days: 1, hourHeight: 48 }),
    );
    const { today } = await calendarWith();
    const column = (await screen.findAllByRole('group')).find(
      (each) => each.getAttribute('data-cal-slots') === today,
    )!;
    const at = { clientX: 10, clientY: 14 * 48 + 5 };
    fireEvent.pointerDown(column, { ...at, button: 0, pointerId: 31 });
    fireEvent.pointerCancel(window, { ...at, pointerId: 31 });
    fireEvent.pointerUp(window, { ...at, pointerId: 32 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Another finger lifting does not end this one's press either.
    fireEvent.pointerDown(column, { ...at, button: 0, pointerId: 33 });
    fireEvent.pointerUp(window, { ...at, pointerId: 34 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.pointerUp(window, { ...at, pointerId: 33 });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('moves a task by dragging it to another day, without opening it', async () => {
    const { today, task, dentist } = await calendarWith();
    const month = await screen.findByRole('grid', { name: 'Month' });
    const line = within(within(month).getByRole('gridcell', { name: 'Today' })).getByRole(
      'button',
      { name: 'Dentist' },
    );
    const tomorrow = month.querySelector(`[data-cal-day="${addDays(today, 1)}"]`);
    fireEvent.pointerDown(line, {
      clientX: 10,
      clientY: 10,
      button: 0,
      pointerType: 'mouse',
      pointerId: 1,
    });
    pointAt(tomorrow);
    fireEvent.pointerMove(window, { clientX: 60, clientY: 10, pointerId: 1 });
    // The day it would land on is outlined while it is over it (R-FB-78).
    expect(tomorrow).toHaveAttribute('data-cal-drop');
    expect(month.querySelectorAll('[data-cal-drop]')).toHaveLength(1);
    fireEvent.pointerUp(window, { clientX: 60, clientY: 10, pointerId: 1 });
    expect(month.querySelectorAll('[data-cal-drop]')).toHaveLength(0);
    fireEvent.click(line);
    expect(task(dentist).schedule).toMatchObject({ start: addDays(today, 1), allDay: true });
    expect(screen.queryByRole('textbox', { name: /title/i })).toBeNull();
  });

  it('scrolls on a swipe across a task, and moves it once a finger holds it (R-FB-99)', async () => {
    const { today, task, dentist } = await calendarWith();
    const month = await screen.findByRole('grid', { name: 'Month' });
    const line = () =>
      within(within(month).getByRole('gridcell', { name: 'Today' })).getByRole('button', {
        name: 'Dentist',
      });
    const later = month.querySelector(`[data-cal-day="${addDays(today, 2)}"]`);
    const touch = { pointerType: 'touch', pointerId: 5 };
    // A swipe straight away: the calendar scrolls, the task stays.
    fireEvent.pointerDown(line(), { clientX: 10, clientY: 10, button: 0, ...touch });
    pointAt(later);
    fireEvent.pointerMove(window, { clientX: 90, clientY: 12, ...touch });
    fireEvent.pointerUp(window, { clientX: 90, clientY: 12, ...touch });
    expect(task(dentist).schedule).toMatchObject({ start: today });
    // Held a moment first: it is picked up and moves.
    fireEvent.pointerDown(line(), { clientX: 10, clientY: 10, button: 0, ...touch });
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    fireEvent.pointerMove(window, { clientX: 90, clientY: 12, ...touch });
    fireEvent.pointerUp(window, { clientX: 90, clientY: 12, ...touch });
    expect(task(dentist).schedule).toMatchObject({ start: addDays(today, 2), allDay: true });
  });

  it('stretches a task from its top edge and its bottom edge', async () => {
    localStorage.setItem(
      'pecklist.calendar',
      JSON.stringify({ mode: 'days', days: 1, hourHeight: 48 }),
    );
    const { today, task, standup } = await calendarWith();
    const block = await screen.findByRole('button', { name: /Standup/ });
    const top = block.querySelector('[data-cal-grip="top"]')!;
    fireEvent.pointerDown(top, { clientX: 10, clientY: 9 * 48, button: 0, pointerId: 6 });
    fireEvent.pointerMove(window, { clientX: 10, clientY: 8 * 48, pointerId: 6 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 8 * 48, pointerId: 6 });
    expect(task(standup).schedule).toMatchObject({
      start: `${today}T08:00`,
      end: `${today}T10:00`,
    });
    const bottom = (await screen.findByRole('button', { name: /Standup/ })).querySelector(
      '[data-cal-grip="bottom"]',
    )!;
    fireEvent.pointerDown(bottom, { clientX: 10, clientY: 10 * 48, button: 0, pointerId: 7 });
    fireEvent.pointerMove(window, { clientX: 10, clientY: 11.5 * 48, pointerId: 7 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 11.5 * 48, pointerId: 7 });
    expect(task(standup).schedule).toMatchObject({
      start: `${today}T08:00`,
      end: `${today}T11:30`,
    });
  });

  it('leaves a task alone when its grip is clicked without a pull (QA, PL-093)', async () => {
    localStorage.setItem(
      'pecklist.calendar',
      JSON.stringify({ mode: 'days', days: 1, hourHeight: 48 }),
    );
    const { today, task, standup } = await calendarWith();
    const block = await screen.findByRole('button', { name: /Standup/ });
    const bottom = block.querySelector('[data-cal-grip="bottom"]')!;
    // 10 px above the end snaps to 9:45: before, a click there cut 15 minutes off.
    const y = 10 * 48 - 10;
    fireEvent.pointerDown(bottom, { clientX: 10, clientY: y, button: 0, pointerId: 41 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: y, pointerId: 41 });
    // A wobble of a couple of pixels is still not a pull.
    fireEvent.pointerDown(bottom, { clientX: 10, clientY: y, button: 0, pointerId: 42 });
    fireEvent.pointerMove(window, { clientX: 10, clientY: y + 2, pointerId: 42 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: y + 2, pointerId: 42 });
    expect(task(standup).schedule).toMatchObject({
      start: `${today}T09:00`,
      end: `${today}T10:00`,
    });
    // A real pull from there moves the end by as much as the hand moved (half an hour), not to
    // the quarter the pointer started on; and it counts even when no move event came.
    fireEvent.pointerDown(bottom, { clientX: 10, clientY: y, button: 0, pointerId: 43 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: y + 24, pointerId: 43 });
    expect(task(standup).schedule).toMatchObject({
      start: `${today}T09:00`,
      end: `${today}T10:30`,
    });
  });

  it('picks tasks with Shift-click and moves them together by the same offset (PL-093)', async () => {
    localStorage.setItem(
      'pecklist.calendar',
      JSON.stringify({ mode: 'days', days: 1, hourHeight: 48 }),
    );
    const { store, today, zone, task, standup } = await calendarWith();
    let review = '';
    store.getState().apply((ctx, ws) => {
      const made = createTask(ctx, ws, {
        title: 'Review',
        listId: inboxList(ws).id,
        schedule: { start: `${today}T11:00`, end: `${today}T11:30`, allDay: false, timeZone: zone },
      });
      review = made.task.id;
      return made.workspace;
    });
    const block = (name: RegExp) => screen.findByRole('button', { name });

    // Shift-click picks instead of opening; then a plain click picks the next one.
    fireEvent.click(await block(/Standup/), { shiftKey: true });
    const bar = await screen.findByRole('toolbar', { name: 'Picked tasks' });
    expect(await block(/Standup/)).toHaveAttribute('aria-pressed', 'true');
    expect(await block(/Review/)).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('textbox', { name: /title/i })).toBeNull();
    fireEvent.click(await block(/Review/));
    expect(await block(/Review/)).toHaveAttribute('aria-pressed', 'true');
    expect(within(bar).getByText('2 selected')).toBeInTheDocument();

    // Standup dragged from 9:00 to 2 PM: Review goes along, 11:00 to 4 PM, each its own length.
    const column = document.querySelector(`[data-cal-slots="${today}"]`)!;
    fireEvent.pointerDown(await block(/Standup/), {
      clientX: 10,
      clientY: 9 * 48,
      button: 0,
      pointerType: 'mouse',
      pointerId: 21,
    });
    pointAt(column);
    fireEvent.pointerMove(window, { clientX: 10, clientY: 14 * 48, pointerId: 21 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 14 * 48, pointerId: 21 });
    expect(task(standup).schedule).toMatchObject({
      start: `${today}T14:00`,
      end: `${today}T15:00`,
    });
    expect(task(review).schedule).toMatchObject({
      start: `${today}T16:00`,
      end: `${today}T16:30`,
    });
    // One change to undo for both, and it says so.
    expect(await screen.findByText('2 tasks changed')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(task(review).schedule).toMatchObject({ start: `${today}T11:00` }));
    expect(task(standup).schedule).toMatchObject({ start: `${today}T09:00` });

    // Clicking a picked task lets it go; Stop selecting ends it, and a click opens again.
    fireEvent.click(await block(/Review/));
    expect(await block(/Review/)).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(within(bar).getByRole('button', { name: 'Stop selecting' }));
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Picked tasks' })).toBeNull());
    expect(await block(/Review/)).not.toHaveAttribute('aria-pressed');
  });

  it('picks a task held by a finger and let go without moving (PL-093)', async () => {
    const { task, today, dentist } = await calendarWith();
    const month = await screen.findByRole('grid', { name: 'Month' });
    const line = () =>
      within(within(month).getByRole('gridcell', { name: 'Today' })).getByRole('button', {
        name: 'Dentist',
      });
    const touch = { pointerType: 'touch', pointerId: 9 };
    fireEvent.pointerDown(line(), { clientX: 10, clientY: 10, button: 0, ...touch });
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    fireEvent.pointerUp(window, { clientX: 10, clientY: 10, ...touch });
    fireEvent.click(line());
    expect(await screen.findByRole('toolbar', { name: 'Picked tasks' })).toBeInTheDocument();
    expect(line()).toHaveAttribute('aria-pressed', 'true');
    // It stayed where it was, and did not open.
    expect(task(dentist).schedule).toMatchObject({ start: today });
    expect(screen.queryByRole('textbox', { name: /title/i })).toBeNull();
  });

  it('shows the times a task would get while it is stretched or dragged', async () => {
    localStorage.setItem(
      'pecklist.calendar',
      JSON.stringify({ mode: 'days', days: 1, hourHeight: 48 }),
    );
    const { today } = await calendarWith();
    // The times shown while stretching or dragging (the Undo after a change is a status too).
    const times = () =>
      screen
        .queryAllByRole('status')
        .map((each) => each.textContent ?? '')
        .find((text) => /\d:\d\d/.test(text)) ?? null;
    const block = await screen.findByRole('button', { name: /Standup/ });
    // Stretching the bottom edge: the label follows before letting go.
    const bottom = block.querySelector('[data-cal-grip="bottom"]')!;
    fireEvent.pointerDown(bottom, { clientX: 10, clientY: 10 * 48, button: 0, pointerId: 11 });
    fireEvent.pointerMove(window, { clientX: 10, clientY: 10.5 * 48, pointerId: 11 });
    expect(times()).toMatch(/9:00\sAM - 10:30\sAM/);
    fireEvent.pointerUp(window, { clientX: 10, clientY: 10.5 * 48, pointerId: 11 });
    expect(times()).toBeNull();

    // Dragging it over 2 PM: an outline there at its own length, with its times.
    const moved = await screen.findByRole('button', { name: /Standup/ });
    const column = document.querySelector(`[data-cal-slots="${today}"]`)!;
    fireEvent.pointerDown(moved, {
      clientX: 10,
      clientY: 9 * 48 + 10,
      button: 0,
      pointerType: 'mouse',
      pointerId: 12,
    });
    pointAt(column);
    fireEvent.pointerMove(window, { clientX: 10, clientY: 14 * 48 + 12, pointerId: 12 });
    expect(document.querySelector('[data-cal-preview]')).not.toBeNull();
    expect(times()).toMatch(/2:00\sPM - 3:30\sPM/);
    fireEvent.pointerUp(window, { clientX: 10, clientY: 14 * 48 + 12, pointerId: 12 });
    expect(document.querySelector('[data-cal-preview]')).toBeNull();
  });

  it('opens big time grips on a long hold, for tasks too short to grab by the edge', async () => {
    localStorage.setItem(
      'pecklist.calendar',
      JSON.stringify({ mode: 'days', days: 1, hourHeight: 48 }),
    );
    const { today, task, standup } = await calendarWith();
    const block = await screen.findByRole('button', { name: /Standup/ });
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(block, {
        clientX: 10,
        clientY: 9 * 48 + 10,
        button: 0,
        pointerType: 'touch',
        pointerId: 8,
      });
      act(() => vi.advanceTimersByTime(500));
      fireEvent.pointerUp(window, {
        clientX: 10,
        clientY: 9 * 48 + 10,
        pointerType: 'touch',
        pointerId: 8,
      });
      fireEvent.click(block);
    } finally {
      vi.useRealTimers();
    }
    // The hold did not open the task; the grips are out.
    expect(screen.queryByRole('textbox', { name: /title/i })).toBeNull();
    const top = document.querySelector('[data-cal-big-grip="top"]')!;
    expect(document.querySelector('[data-cal-big-grip="bottom"]')).not.toBeNull();
    fireEvent.pointerDown(top, { clientX: 10, clientY: 9 * 48, button: 0, pointerId: 9 });
    fireEvent.pointerMove(window, { clientX: 10, clientY: 8.5 * 48, pointerId: 9 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 8.5 * 48, pointerId: 9 });
    expect(task(standup).schedule).toMatchObject({
      start: `${today}T08:30`,
      end: `${today}T10:00`,
    });
    // A tap on empty time puts the grips away (and adds nothing).
    const column = document.querySelector(`[data-cal-slots="${today}"]`)!;
    fireEvent.pointerDown(column, { clientX: 10, clientY: 15 * 48, button: 0 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 15 * 48 });
    expect(document.querySelector('[data-cal-big-grip]')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  describe('Year', () => {
    async function yearWith() {
      const made = await calendarWith();
      const modes = await screen.findByRole('group', { name: 'Calendar view' });
      await userEvent.click(within(modes).getByRole('button', { name: 'Year' }));
      return { ...made, modes };
    }
    const dayIn = (date: string) => document.querySelector(`[data-year-day="${date}"]`)!;
    /** Scroll a month (`YYYY-MM`) into view, as a finger or a wheel would. */
    async function showMonth(month: string) {
      const box = document.querySelector('.year-months')!.parentElement!;
      const thisYear = new Date().getFullYear();
      box.scrollTop = monthTop(yearLayout(0, 600, thisYear - SPAN_YEARS), month);
      fireEvent.scroll(box);
      await waitFor(() =>
        expect(document.querySelector(`[data-year-month="${month}"]`)).not.toBeNull(),
      );
    }

    // In a month's last days Month is titled next month (the week holding the 1st counts as the
    // new one) with today in its top row. Year and Days then opened on that month: on 27
    // December 2026, a Sunday, Year showed 2027 with today nowhere in it.
    it('opens on today from a Month that is titled next month in a month\u2019s last days', async () => {
      vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
      vi.setSystemTime(new Date(2026, 11, 27, 12, 0));
      await calendarWith();
      const modes = await screen.findByRole('group', { name: 'Calendar view' });
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('January 2027');
      await userEvent.click(within(modes).getByRole('button', { name: 'Year' }));
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('2026');
      await userEvent.click(within(modes).getByRole('button', { name: 'Month' }));
      await userEvent.click(within(modes).getByRole('button', { name: 'Days' }));
      // Days begins on today, not on the 1st.
      expect(document.querySelector('[data-cal-slots]')).toHaveAttribute(
        'data-cal-slots',
        '2026-12-27',
      );
    });

    it('draws the months near the view, says how busy each day is, and is remembered', async () => {
      const { today, modes } = await yearWith();
      const year = today.slice(0, 4);
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(year);
      // Widest view to narrowest (Ben, 2026-11-06).
      expect(
        within(modes)
          .getAllByRole('button')
          .map((button) => button.getAttribute('aria-label')),
      ).toEqual(['Year', 'Month', 'Days']);
      expect(within(modes).getByRole('button', { name: 'Year' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(document.querySelector(`[data-year-month="${today.slice(0, 7)}"]`)).not.toBeNull();
      // Dentist (scheduled and due today, counted once) and Standup; Someday has no date.
      const day = dayIn(today);
      expect(day).toHaveAccessibleName(expect.stringMatching(/^Today, .+, 2 open tasks$/));
      expect(day).toHaveAttribute('data-today');
      expect(day.getAttribute('data-heat')).not.toBe('0');
      await showMonth(`${year}-06`);
      const free = dayIn(today.endsWith('-06-15') ? `${year}-06-16` : `${year}-06-15`);
      expect(free).toHaveAttribute('data-heat', '0');
      expect(free.getAttribute('aria-label')).toMatch(/no open tasks$/);
      expect(JSON.parse(localStorage.getItem('pecklist.calendar')!)).toMatchObject({
        mode: 'year',
      });
    });

    it('leaves out what is done, and follows the calendar as tasks change', async () => {
      const { store, today, dentist } = await yearWith();
      act(() => store.getState().apply((ctx, ws) => setTaskStatus(ctx, ws, dentist, 'done')));
      await waitFor(() =>
        expect(dayIn(today)).toHaveAccessibleName(
          expect.stringMatching(/^Today, .+, 1 open task$/),
        ),
      );
    });

    it('counts a repeating task on the dates to come, and names each day with its weekday', async () => {
      const { store, today, standup } = await yearWith();
      act(() =>
        store
          .getState()
          .apply((ctx, ws) => updateTask(ctx, ws, standup, { recurrence: 'FREQ=DAILY' })),
      );
      const next = Number(today.slice(0, 4)) + 1;
      await userEvent.click(screen.getByRole('button', { name: 'Next' }));
      const day = `${next}-03-10`;
      const weekday = new Intl.DateTimeFormat(undefined, {
        weekday: 'long',
        timeZone: 'UTC',
      }).format(new Date(`${day}T12:00:00Z`));
      await waitFor(() =>
        expect(dayIn(day)).toHaveAccessibleName(
          expect.stringMatching(new RegExp(`^${weekday}, .+${next}, 1 open task$`)),
        ),
      );
    });

    it('opens a day in Days, keeping the count of days picked', async () => {
      const { today } = await yearWith();
      const year = today.slice(0, 4);
      await showMonth(`${year}-03`);
      await userEvent.click(dayIn(`${year}-03-10`));
      expect(screen.getByRole('slider', { name: 'Days shown' })).toHaveAttribute(
        'aria-valuenow',
        '7',
      );
      expect(document.querySelector('[data-cal-slots]')).toHaveAttribute(
        'data-cal-slots',
        `${year}-03-10`,
      );
    });

    it('opens a month by its name', async () => {
      const { today } = await yearWith();
      await showMonth(`${today.slice(0, 4)}-03`);
      await userEvent.click(screen.getByRole('button', { name: 'Open March' }));
      expect(await screen.findByRole('grid', { name: 'Month' })).toBeInTheDocument();
      expect(document.querySelector(`[data-cal-day="${today.slice(0, 4)}-03-01"]`)).not.toBeNull();
      expect(screen.getByRole('slider', { name: 'Weeks shown' })).toBeInTheDocument();
    });

    it('pages by a year, comes back with Today, and takes that year to Month', async () => {
      const { today, modes } = await yearWith();
      const year = Number(today.slice(0, 4));
      await userEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(String(year + 1));
      expect(dayIn(`${year + 1}-01-01`)).not.toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Go to today' }));
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(String(year));
      await userEvent.click(screen.getByRole('button', { name: 'Previous' }));
      await userEvent.click(within(modes).getByRole('button', { name: 'Month' }));
      expect(document.querySelector(`[data-cal-day="${shiftMonths(today, -12)}"]`)).not.toBeNull();
    });

    it('walks the days with the arrow keys from a single Tab stop', async () => {
      midMonth();
      const { today } = await yearWith();
      const stops = document.querySelectorAll('[data-year-day][tabindex="0"]');
      expect(stops).toHaveLength(1);
      expect(stops[0]).toBe(dayIn(today));
      const start = `${today.slice(0, 4)}-06-15`;
      await showMonth(start.slice(0, 7));
      (dayIn(start) as HTMLElement).focus();
      await userEvent.keyboard('{ArrowRight}{ArrowDown}');
      expect(document.activeElement).toBe(dayIn(addDays(start, 8)));
      expect(document.querySelectorAll('[data-year-day][tabindex="0"]')).toHaveLength(1);
      await userEvent.keyboard('{Enter}');
      expect(document.querySelector('[data-cal-slots]')).toHaveAttribute(
        'data-cal-slots',
        addDays(start, 8),
      );
    });

    it('scrolls on into the next year and back, and the title follows', async () => {
      const { today } = await yearWith();
      const year = Number(today.slice(0, 4));
      const title = () => screen.getByRole('heading', { level: 2 });
      await showMonth(`${year + 1}-03`);
      await waitFor(() => expect(title()).toHaveTextContent(String(year + 1)));
      expect(screen.getByRole('heading', { level: 3, name: String(year + 1) })).toBeInTheDocument();
      // A month away from this year says which year it is.
      expect(screen.getByRole('grid', { name: `March ${year + 1}` })).toBeInTheDocument();
      // Only what is near is there, however far it goes.
      expect(document.querySelectorAll('[data-year-month]').length).toBeLessThanOrEqual(24);
      // It is still one Tab stop, on a day in view.
      expect(document.querySelectorAll('[data-year-day][tabindex="0"]')).toHaveLength(1);

      await showMonth(`${year + 40}-12`);
      await waitFor(() => expect(title()).toHaveTextContent(String(year + 40)));
      await showMonth(`${year - 1}-07`);
      await waitFor(() => expect(title()).toHaveTextContent(String(year - 1)));
      await userEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(title()).toHaveTextContent(String(year));
      expect(dayIn(`${year}-01-01`)).not.toBeNull();
    });

    it('shades another year only once the scrolling has stopped', async () => {
      const { store, today, zone } = await yearWith();
      const year = Number(today.slice(0, 4));
      const busy = `${year + 1}-03-10`;
      act(() =>
        store.getState().apply(
          (ctx, ws) =>
            createTask(ctx, ws, {
              title: 'Next year',
              listId: inboxList(ws).id,
              schedule: { start: busy, end: null, allDay: true, timeZone: zone },
            }).workspace,
        ),
      );
      const box = document.querySelector('.year-months')!.parentElement!;
      const top = monthTop(yearLayout(0, 600, year - SPAN_YEARS), `${year + 1}-03`);
      vi.useFakeTimers({
        toFake: [
          'setTimeout',
          'clearTimeout',
          'performance',
          'requestAnimationFrame',
          'cancelAnimationFrame',
        ],
      });
      try {
        // A scroll that keeps going: the months are drawn, and nothing is worked out for them.
        for (const step of [3, 2, 1, 0]) {
          box.scrollTop = top - step;
          fireEvent.scroll(box);
          act(() => vi.advanceTimersByTime(50));
        }
        expect(dayIn(busy)).toHaveAttribute('data-heat', '0');
        act(() => vi.advanceTimersByTime(200));
        expect(dayIn(busy).getAttribute('data-heat')).not.toBe('0');
      } finally {
        vi.useRealTimers();
      }
    });

    it('sets Unscheduled and the dial aside, and brings them back', async () => {
      await calendarWith();
      await userEvent.click(screen.getByRole('button', { name: 'Unscheduled' }));
      expect(screen.getByRole('list', { name: 'Unscheduled' })).toBeInTheDocument();
      const modes = screen.getByRole('group', { name: 'Calendar view' });
      await userEvent.click(within(modes).getByRole('button', { name: 'Year' }));
      expect(screen.queryByRole('list', { name: 'Unscheduled' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Unscheduled' })).toBeNull();
      expect(screen.queryByRole('slider')).toBeNull();
      await userEvent.click(within(modes).getByRole('button', { name: 'Month' }));
      expect(screen.getByRole('list', { name: 'Unscheduled' })).toBeInTheDocument();
    });
  });

  it('picks days by dragging across them, and shows just those', async () => {
    const { today } = await calendarWith();
    const month = await screen.findByRole('grid', { name: 'Month' });
    const first = month.querySelector(`[data-cal-day="${today}"]`)!;
    const third = month.querySelector(`[data-cal-day="${addDays(today, 2)}"]`);
    fireEvent.pointerDown(first, { clientX: 5, clientY: 5, button: 0, pointerId: 2 });
    pointAt(third);
    fireEvent.pointerMove(window, { clientX: 200, clientY: 5, pointerId: 2 });
    fireEvent.pointerUp(window, { clientX: 200, clientY: 5, pointerId: 2 });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Show these 3 days' }));
    expect(screen.getByRole('slider', { name: 'Days shown' })).toHaveAttribute(
      'aria-valuenow',
      '3',
    );
  });
});
