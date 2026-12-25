import { describe, expect, it } from 'vitest';
import { testContext } from '../test/fixtures.ts';
import { getEntity, putEntity } from './collections.ts';
import { createList, deleteList, inboxList } from './lists.ts';
import { members } from './ops.ts';
import { byDateThenOrder } from './filters.ts';
import { listTasks, subtaskTree, todayTasks } from './queries.ts';
import {
  ancestors,
  canIndent,
  canNestUnder,
  createTask,
  deleteTask,
  descendants,
  detachTask,
  indentTask,
  MAX_SUBTASK_DEPTH,
  moveTask,
  nestUnder,
  outdentTask,
  rescheduleTo,
  restoreTask,
  setCompletedAt,
  setTaskStatus,
  setTaskTag,
  siblings,
  isPinned,
  pinnedFirst,
  placeAmongPins,
  placeBetween,
  postponeTo,
  setPinned,
  taskDepth,
  toggleTaskDone,
  updateTask,
  setTaskProgress,
  subtreeHeight,
} from './tasks.ts';
import type { WorkspaceFile } from './types.ts';
import { createWorkspace } from './workspace.ts';

function setup() {
  const ctx = testContext();
  let ws: WorkspaceFile = createWorkspace(ctx);
  const inbox = inboxList(ws).id;
  const add = (title: string, extra: Partial<Parameters<typeof createTask>[2]> = {}) => {
    const result = createTask(ctx, ws, { title, listId: inbox, ...extra });
    ws = result.workspace;
    return result.task;
  };
  return {
    ctx,
    inbox,
    add,
    get ws() {
      return ws;
    },
    set ws(next) {
      ws = next;
    },
  };
}

const titles = (tasks: { title: string }[]) => tasks.map((task) => task.title);

describe('createTask', () => {
  it('appends to the end of its siblings, trimmed, open, priority none', () => {
    const s = setup();
    s.add('  first ');
    s.add('second');
    const order = siblings(s.ws, s.inbox, null);
    expect(titles(order)).toEqual(['first', 'second']);
    expect(order[0]).toMatchObject({
      status: 'open',
      priority: 0,
      parentId: null,
      sectionId: null,
    });
  });

  it('creates subtasks in the parent list', () => {
    const s = setup();
    const parent = s.add('Mow');
    const child = s.add('Edge', { parentId: parent.id, listId: 'ignored' });
    expect(child).toMatchObject({ listId: s.inbox, sectionId: null, parentId: parent.id });
  });

  it('applies initial tags', () => {
    const s = setup();
    const task = s.add('Tagged', { tags: ['01TESTTAG00000000000000001'] });
    expect(members(task.tags)).toEqual(['01TESTTAG00000000000000001']);
  });
});

describe('status', () => {
  it('completes with subtasks and reopens only the task', () => {
    const s = setup();
    const parent = s.add('Parent');
    const child = s.add('Child', { parentId: parent.id });
    s.ws = toggleTaskDone(s.ctx, s.ws, parent.id);
    expect(getEntity(s.ws, 'tasks', parent.id)).toMatchObject({
      status: 'done',
      completedBy: s.ctx.userId,
    });
    expect(getEntity(s.ws, 'tasks', child.id)?.status).toBe('done');
    s.ws = toggleTaskDone(s.ctx, s.ws, parent.id);
    expect(getEntity(s.ws, 'tasks', parent.id)).toMatchObject({
      status: 'open',
      completedAt: null,
    });
    expect(getEntity(s.ws, 'tasks', child.id)?.status).toBe('done');
  });

  it("supports won't do", () => {
    const s = setup();
    const task = s.add('Skip');
    s.ws = setTaskStatus(s.ctx, s.ws, task.id, 'wontdo');
    expect(getEntity(s.ws, 'tasks', task.id)?.status).toBe('wontdo');
  });
});

describe('update and tags', () => {
  it('updates fields', () => {
    const s = setup();
    const task = s.add('Old');
    s.ws = updateTask(s.ctx, s.ws, task.id, { title: 'New', priority: 3 });
    expect(getEntity(s.ws, 'tasks', task.id)).toMatchObject({ title: 'New', priority: 3 });
  });

  it('adds and removes tags, no-op when unchanged', () => {
    const s = setup();
    const task = s.add('T');
    s.ws = setTaskTag(s.ctx, s.ws, task.id, 'tag1', true);
    const before = s.ws;
    expect(setTaskTag(s.ctx, s.ws, task.id, 'tag1', true)).toBe(before);
    s.ws = setTaskTag(s.ctx, s.ws, task.id, 'tag1', false);
    expect(members(getEntity(s.ws, 'tasks', task.id)!.tags)).toEqual([]);
  });

  it('throws for unknown tasks', () => {
    const s = setup();
    expect(() => updateTask(s.ctx, s.ws, 'missing', { title: 'x' })).toThrow('not found');
  });
});

describe('delete and restore', () => {
  it('trashes a subtree and restores it together', () => {
    const s = setup();
    const parent = s.add('Parent');
    const child = s.add('Child', { parentId: parent.id });
    s.ws = deleteTask(s.ctx, s.ws, parent.id);
    expect(getEntity(s.ws, 'tasks', child.id)?.deletedAt).not.toBeNull();
    expect(descendants(s.ws, parent.id)).toEqual([]);
    s.ws = restoreTask(s.ctx, s.ws, parent.id);
    expect(getEntity(s.ws, 'tasks', parent.id)?.deletedAt).toBeNull();
    expect(getEntity(s.ws, 'tasks', child.id)?.deletedAt).toBeNull();
    expect(restoreTask(s.ctx, s.ws, parent.id)).toBe(s.ws);
  });

  it('does not restore a subtask deleted separately earlier', () => {
    const s = setup();
    const parent = s.add('Parent');
    const early = s.add('Early', { parentId: parent.id });
    s.ws = deleteTask(s.ctx, s.ws, early.id);
    s.ctx.now = (() => {
      const t = Date.now();
      return () => t;
    })();
    s.ws = deleteTask(s.ctx, s.ws, parent.id);
    s.ws = restoreTask(s.ctx, s.ws, parent.id);
    expect(getEntity(s.ws, 'tasks', early.id)?.deletedAt).not.toBeNull();
  });

  // Deleted first, then its list was deleted: restored, it was a live task in a list that is
  // gone, so it showed nowhere, not in the Trash either (2026-12-24 review).
  it('brings a task whose list has since been deleted back to the Mess Drawer, subtasks too', () => {
    const s = setup();
    const made = createList(s.ctx, s.ws, { name: 'Trip', color: '#CFE3A3' });
    s.ws = made.workspace;
    const parent = s.add('Pack', { listId: made.list.id });
    const child = s.add('Socks', { listId: made.list.id, parentId: parent.id });
    s.ws = deleteTask(s.ctx, s.ws, parent.id);
    s.ctx.now = (() => {
      const t = Date.now() + 5000;
      return () => t;
    })();
    s.ws = deleteList(s.ctx, s.ws, made.list.id);
    s.ws = restoreTask(s.ctx, s.ws, parent.id);
    expect(getEntity(s.ws, 'tasks', parent.id)).toMatchObject({ deletedAt: null, listId: s.inbox });
    expect(getEntity(s.ws, 'tasks', child.id)).toMatchObject({ deletedAt: null, listId: s.inbox });
    expect(titles(listTasks(s.ws, s.inbox))).toContain('Pack');
  });

  it('moves a restored subtask to the top level when its parent is still trashed', () => {
    const s = setup();
    const parent = s.add('Parent');
    const child = s.add('Child', { parentId: parent.id });
    s.ws = deleteTask(s.ctx, s.ws, child.id);
    s.ctx.now = (() => {
      const t = Date.now();
      return () => t;
    })();
    s.ws = deleteTask(s.ctx, s.ws, parent.id);
    s.ws = restoreTask(s.ctx, s.ws, child.id);
    expect(getEntity(s.ws, 'tasks', child.id)).toMatchObject({ deletedAt: null, parentId: null });
  });
});

describe('moveTask', () => {
  // Two devices adding to one list while offline give their tasks the same key. A drop between
  // those two threw, so the drag did nothing, every time (2026-12-24 review).
  it('moves between two tasks that share a key, landing past both', () => {
    const s = setup();
    const a = s.add('a');
    const b = s.add('b');
    const c = s.add('c');
    s.ws = putEntity(s.ws, 'tasks', { ...getEntity(s.ws, 'tasks', b.id)!, order: a.order });
    expect(() => {
      s.ws = moveTask(s.ctx, s.ws, c.id, { listId: s.inbox, afterId: a.id });
    }).not.toThrow();
    const moved = getEntity(s.ws, 'tasks', c.id)!;
    expect(moved.order > a.order).toBe(true);
    s.ws = moveTask(s.ctx, s.ws, c.id, { listId: s.inbox, beforeId: b.id });
    expect(getEntity(s.ws, 'tasks', c.id)!.order < a.order).toBe(true);
  });

  it('reorders before and after siblings', () => {
    const s = setup();
    const a = s.add('a');
    const b = s.add('b');
    const c = s.add('c');
    s.ws = moveTask(s.ctx, s.ws, c.id, { listId: s.inbox, beforeId: a.id });
    expect(titles(siblings(s.ws, s.inbox, null))).toEqual(['c', 'a', 'b']);
    s.ws = moveTask(s.ctx, s.ws, c.id, { listId: s.inbox, afterId: b.id });
    expect(titles(siblings(s.ws, s.inbox, null))).toEqual(['a', 'b', 'c']);
    s.ws = moveTask(s.ctx, s.ws, a.id, { listId: s.inbox, afterId: b.id });
    expect(titles(siblings(s.ws, s.inbox, null))).toEqual(['b', 'a', 'c']);
    s.ws = moveTask(s.ctx, s.ws, a.id, { listId: s.inbox });
    expect(titles(siblings(s.ws, s.inbox, null))).toEqual(['b', 'c', 'a']);
  });

  it('only rewrites the moved task and its subtree', () => {
    const s = setup();
    const a = s.add('a');
    const b = s.add('b');
    const before = s.ws;
    s.ws = moveTask(s.ctx, s.ws, b.id, { listId: s.inbox, beforeId: a.id });
    expect(getEntity(s.ws, 'tasks', a.id)).toBe(getEntity(before, 'tasks', a.id));
  });

  it('nests under a parent and carries subtasks to another list', () => {
    const s = setup();
    const parent = s.add('Parent');
    const child = s.add('Child', { parentId: parent.id });
    const other = s.add('Other');
    const later = createList(s.ctx, s.ws, { name: 'Later', color: '#CFE3A3' });
    s.ws = moveTask(s.ctx, later.workspace, parent.id, { listId: later.list.id });
    expect(getEntity(s.ws, 'tasks', child.id)?.listId).toBe(later.list.id);
    s.ws = moveTask(s.ctx, s.ws, other.id, { listId: s.inbox, parentId: parent.id });
    expect(getEntity(s.ws, 'tasks', other.id)).toMatchObject({
      parentId: parent.id,
      listId: later.list.id,
      sectionId: null,
    });
  });

  it('refuses cycles and unknown siblings', () => {
    const s = setup();
    const parent = s.add('Parent');
    const child = s.add('Child', { parentId: parent.id });
    expect(() => moveTask(s.ctx, s.ws, parent.id, { listId: s.inbox, parentId: child.id })).toThrow(
      'inside itself',
    );
    expect(() =>
      moveTask(s.ctx, s.ws, parent.id, { listId: s.inbox, parentId: parent.id }),
    ).toThrow('inside itself');
    expect(() => moveTask(s.ctx, s.ws, parent.id, { listId: s.inbox, beforeId: 'x' })).toThrow(
      'not found',
    );
    expect(() => moveTask(s.ctx, s.ws, parent.id, { listId: s.inbox, afterId: 'x' })).toThrow(
      'not found',
    );
  });

  it('keeps deleted tasks out of sibling order', () => {
    const s = setup();
    const a = s.add('a');
    s.add('b');
    s.ws = putEntity(s.ws, 'tasks', {
      ...getEntity(s.ws, 'tasks', a.id)!,
      deletedAt: '2026-10-20T00:00:00.000Z',
    });
    expect(titles(siblings(s.ws, s.inbox, null))).toEqual(['b']);
  });
});

describe('rescheduleTo', () => {
  it('moves the start date, keeping time and range length; ignores undated tasks', () => {
    const s = setup();
    const timed = s.add('timed', {
      schedule: {
        start: '2026-10-10T09:30',
        end: '2026-10-12T11:00',
        allDay: false,
        timeZone: 'UTC',
      },
    });
    const undated = s.add('undated');
    s.ws = rescheduleTo(s.ctx, s.ws, [timed.id, undated.id], '2026-10-20');
    expect(getEntity(s.ws, 'tasks', timed.id)?.schedule).toMatchObject({
      start: '2026-10-20T09:30',
      end: '2026-10-22T11:00',
    });
    expect(getEntity(s.ws, 'tasks', undated.id)?.schedule).toBeNull();
  });
});

describe('postponeTo: the Overdue group, Postpone', () => {
  // Saturday 2026-11-14; the tasks were due the Tuesday before, or earlier.
  const today = '2026-11-14';
  const day = (start: string) => ({
    start,
    end: null,
    allDay: start.length === 10,
    timeZone: 'UTC',
  });
  const after = (s: ReturnType<typeof setup>, id: string) => getEntity(s.ws, 'tasks', id)!;

  it('moves a weekly repeat to its next date when that is within a week, never onto a day it does not have', () => {
    const s = setup();
    const tuesdays = s.add('Bins', {
      schedule: day('2026-11-10'),
      recurrence: 'FREQ=WEEKLY;BYDAY=TU',
    });
    const saturdays = s.add('Pills', {
      schedule: day('2026-11-07'),
      recurrence: 'FREQ=WEEKLY;BYDAY=SA',
    });
    s.ws = postponeTo(s.ctx, s.ws, [tuesdays.id, saturdays.id], today);
    expect(after(s, tuesdays.id).schedule?.start).toBe('2026-11-17');
    // Today is one of its days, so it is today.
    expect(after(s, saturdays.id).schedule?.start).toBe('2026-11-14');
    expect(after(s, tuesdays.id).recurrence).toBe('FREQ=WEEKLY;BYDAY=TU');
  });

  it('a weekly task postponed on Wednesday goes to the next Tuesday', () => {
    const s = setup();
    const bins = s.add('Bins', { schedule: day('2026-11-10'), recurrence: 'FREQ=WEEKLY;BYDAY=TU' });
    s.ws = postponeTo(s.ctx, s.ws, [bins.id], '2026-11-11');
    expect(after(s, bins.id).schedule?.start).toBe('2026-11-17');
  });

  it('a monthly or yearly one goes to today, rule as it was, however near its next date is', () => {
    const rentOn = (today: string) => {
      const s = setup();
      const rent = s.add('Rent', {
        schedule: day('2026-11-01'),
        recurrence: 'FREQ=MONTHLY;BYMONTHDAY=1;COUNT=12',
      });
      const yearly = s.add('Register the car', {
        schedule: day('2025-11-28T09:00'),
        recurrence: 'FREQ=YEARLY',
      });
      s.ws = postponeTo(s.ctx, s.ws, [rent.id, yearly.id], today);
      return { rent: after(s, rent.id), yearly: after(s, yearly.id) };
    };
    // November's rent stays in front of you instead of going to Dec 1.
    const early = rentOn('2026-11-03');
    expect(early.rent.schedule?.start).toBe('2026-11-03');
    expect(early.rent.recurrence).toBe('FREQ=MONTHLY;BYMONTHDAY=1;COUNT=12');
    // Still so five days before Dec 1, and two before the car's next date.
    const late = rentOn('2026-11-26');
    expect(late.rent.schedule?.start).toBe('2026-11-26');
    expect(late.yearly.schedule?.start).toBe('2026-11-26T09:00');
  });

  it('keeps an every-other-week series on its own weeks', () => {
    const s = setup();
    const other = s.add('Book club', {
      schedule: day('2026-11-03'),
      recurrence: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU',
    });
    s.ws = postponeTo(s.ctx, s.ws, [other.id], today);
    // Nov 3, then Nov 17: never Nov 10 or Nov 24.
    expect(after(s, other.id).schedule?.start).toBe('2026-11-17');
  });

  it('passes skipped dates and counts them off as completing would', () => {
    const s = setup();
    const skipping = s.add('Class', {
      schedule: day('2026-11-03'),
      recurrence: 'FREQ=WEEKLY;BYDAY=TU;COUNT=5;X-PL-SKIP=20261117',
    });
    s.ws = postponeTo(s.ctx, s.ws, [skipping.id], '2026-11-20');
    // Five dates: Nov 3, Nov 10, Nov 17 (skipped, still one of the five), Nov 24, Dec 1.
    expect(after(s, skipping.id).schedule?.start).toBe('2026-11-24');
    expect(after(s, skipping.id).recurrence).toBe('FREQ=WEEKLY;BYDAY=TU;COUNT=2');
  });

  it('moves plain intervals, series that ended and tasks that do not repeat to today, times kept', () => {
    const s = setup();
    const everyOther = s.add('Water ferns', {
      schedule: day('2026-11-10T17:00'),
      recurrence: 'FREQ=DAILY;INTERVAL=2',
    });
    const fromDone = s.add('Oil change', {
      schedule: day('2026-11-01'),
      recurrence: 'FREQ=WEEKLY;INTERVAL=2;X-PL-FROM=COMPLETION',
    });
    const ended = s.add('Course', {
      schedule: day('2026-11-03'),
      recurrence: 'FREQ=WEEKLY;BYDAY=TU;UNTIL=20261110',
    });
    const once = s.add('Call', { schedule: day('2026-11-12T08:30') });
    s.ws = postponeTo(s.ctx, s.ws, [everyOther.id, fromDone.id, ended.id, once.id], today);
    expect(after(s, everyOther.id).schedule?.start).toBe('2026-11-14T17:00');
    expect(after(s, fromDone.id).schedule?.start).toBe('2026-11-14');
    expect(after(s, ended.id).schedule?.start).toBe('2026-11-14');
    expect(after(s, once.id).schedule?.start).toBe('2026-11-14T08:30');
  });
});

describe('subtasks', () => {
  /** Titles with two-space indentation per level, from the top level down. */
  const outline = (s: ReturnType<typeof setup>) => {
    const lines: string[] = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const task of s.ws.entities.tasks
        .filter((item) => item.parentId === parentId && item.deletedAt === null)
        .sort((a, b) => (a.order < b.order ? -1 : 1))) {
        lines.push(`${'  '.repeat(depth)}${task.title}`);
        walk(task.id, depth + 1);
      }
    };
    walk(null, 0);
    return lines;
  };

  it('inserts right after a sibling', () => {
    const s = setup();
    const a = s.add('a');
    s.add('c');
    s.add('b', { afterId: a.id });
    expect(outline(s)).toEqual(['a', 'b', 'c']);
  });

  it('indents under the sibling above and outdents back after the parent', () => {
    const s = setup();
    s.add('a');
    const b = s.add('b');
    const c = s.add('c');
    s.add('d');
    s.ws = indentTask(s.ctx, s.ws, b.id);
    s.ws = indentTask(s.ctx, s.ws, c.id);
    // With b nested, a is the sibling above c: c nests under a, after b.
    expect(outline(s)).toEqual(['a', '  b', '  c', 'd']);
    s.ws = indentTask(s.ctx, s.ws, c.id);
    expect(outline(s)).toEqual(['a', '  b', '    c', 'd']);
    expect(taskDepth(s.ws, c.id)).toBe(2);
    expect(titles(ancestors(s.ws, c.id))).toEqual(['a', 'b']);
    s.ws = outdentTask(s.ctx, s.ws, b.id);
    expect(outline(s)).toEqual(['a', 'b', '  c', 'd']);
  });

  it('does nothing without a sibling above or a parent', () => {
    const s = setup();
    const a = s.add('a');
    expect(canIndent(s.ws, a.id)).toBe(false);
    expect(indentTask(s.ctx, s.ws, a.id)).toBe(s.ws);
    expect(outdentTask(s.ctx, s.ws, a.id)).toBe(s.ws);
  });

  it(`stops at ${MAX_SUBTASK_DEPTH} levels`, () => {
    const s = setup();
    let parent = s.add('top');
    for (let level = 1; level <= MAX_SUBTASK_DEPTH; level += 1) {
      parent = s.add(`level ${level}`, { parentId: parent.id });
    }
    expect(() => s.add('too deep', { parentId: parent.id })).toThrow('too deep');
    const sibling = s.add('sibling', { parentId: parent.parentId });
    expect(canIndent(s.ws, sibling.id)).toBe(false);
  });

  it('flattens the subtree, optionally open only', () => {
    const s = setup();
    const root = s.add('root');
    const a = s.add('a', { parentId: root.id });
    s.add('a1', { parentId: a.id });
    const b = s.add('b', { parentId: root.id });
    s.ws = setTaskStatus(s.ctx, s.ws, b.id, 'done');
    const tree = (openOnly: boolean) =>
      subtaskTree(s.ws, root.id, { openOnly }).map(
        (node) => `${node.depth}:${node.task.title}${node.hasChildren ? '+' : ''}`,
      );
    expect(tree(false)).toEqual(['0:a+', '1:a1', '0:b']);
    expect(tree(true)).toEqual(['0:a+', '1:a1']);
  });

  it('shows dated subtasks in Today on their own', () => {
    const s = setup();
    const parent = s.add('parent');
    s.add('child', {
      parentId: parent.id,
      schedule: { start: '2026-10-21', end: null, allDay: true, timeZone: 'UTC' },
    });
    expect(titles(todayTasks(s.ws, '2026-10-21'))).toEqual(['child']);
  });
});

describe('subtask inheritance and detaching', () => {
  it('gives new and newly nested subtasks the parent tags', () => {
    const s = setup();
    const parent = s.add('parent', { tags: ['home'] });
    const child = s.add('child', { parentId: parent.id, tags: ['urgent'] });
    expect(members(getEntity(s.ws, 'tasks', child.id)!.tags).sort()).toEqual(['home', 'urgent']);
    const loose = s.add('loose');
    const looseChild = s.add('loose child', { parentId: loose.id });
    s.ws = moveTask(s.ctx, s.ws, loose.id, { listId: s.inbox, parentId: parent.id });
    expect(members(getEntity(s.ws, 'tasks', loose.id)!.tags)).toEqual(['home']);
    expect(members(getEntity(s.ws, 'tasks', looseChild.id)!.tags)).toEqual(['home']);
  });

  it('detaches a subtask to the top level, right after its top task', () => {
    const s = setup();
    const top = s.add('top');
    const mid = s.add('mid', { parentId: top.id });
    const deep = s.add('deep', { parentId: mid.id });
    s.add('next');
    s.ws = detachTask(s.ctx, s.ws, deep.id);
    expect(titles(siblings(s.ws, s.inbox, null))).toEqual(['top', 'deep', 'next']);
    expect(detachTask(s.ctx, s.ws, top.id)).toBe(s.ws);
  });
});

describe('nesting any task under another', () => {
  it('moves a task with its subtasks under another task, in that task list', () => {
    const s = setup();
    const target = s.add('target', { tags: ['home'] });
    const other = s.add('other');
    const child = s.add('child', { parentId: other.id });
    expect(canNestUnder(s.ws, other.id, target.id)).toBe(true);
    s.ws = nestUnder(s.ctx, s.ws, other.id, target.id);
    expect(getEntity(s.ws, 'tasks', other.id)).toMatchObject({ parentId: target.id });
    expect(members(getEntity(s.ws, 'tasks', child.id)!.tags)).toEqual(['home']);
  });

  it('refuses itself, its own subtasks, its current parent, closed tasks and too deep', () => {
    const s = setup();
    const a = s.add('a');
    const b = s.add('b', { parentId: a.id });
    const done = s.add('done');
    s.ws = setTaskStatus(s.ctx, s.ws, done.id, 'done');
    expect(canNestUnder(s.ws, a.id, a.id)).toBe(false);
    expect(canNestUnder(s.ws, a.id, b.id)).toBe(false);
    expect(canNestUnder(s.ws, b.id, a.id)).toBe(false);
    expect(canNestUnder(s.ws, a.id, done.id)).toBe(false);
    let deepest = s.add('top');
    for (let level = 1; level <= MAX_SUBTASK_DEPTH; level += 1) {
      deepest = s.add(`level ${level}`, { parentId: deepest.id });
    }
    expect(canNestUnder(s.ws, a.id, deepest.id)).toBe(false);
    expect(() => nestUnder(s.ctx, s.ws, a.id, a.id)).toThrow('cannot nest');
  });
});

describe('completion date', () => {
  it('stamps on completion only when empty, keeps a user-set date, clears on reopen', () => {
    const s = setup();
    const a = s.add('a');
    s.ws = setTaskStatus(s.ctx, s.ws, a.id, 'done');
    const stamped = getEntity(s.ws, 'tasks', a.id)!.completedAt;
    expect(stamped).toMatch(/Z$/);
    s.ws = setCompletedAt(s.ctx, s.ws, a.id, '2026-10-01T12:00:00.000Z');
    s.ws = setTaskStatus(s.ctx, s.ws, a.id, 'wontdo');
    expect(getEntity(s.ws, 'tasks', a.id)!.completedAt).toBe('2026-10-01T12:00:00.000Z');
    s.ws = setTaskStatus(s.ctx, s.ws, a.id, 'open');
    expect(getEntity(s.ws, 'tasks', a.id)).toMatchObject({ completedAt: null, completedBy: null });
    // Setting a date on an open task completes it on that date, subtasks included.
    const b = s.add('b');
    const child = s.add('child', { parentId: b.id });
    s.ws = setCompletedAt(s.ctx, s.ws, b.id, '2026-09-30T08:00:00.000Z');
    expect(getEntity(s.ws, 'tasks', b.id)).toMatchObject({
      status: 'done',
      completedAt: '2026-09-30T08:00:00.000Z',
    });
    expect(getEntity(s.ws, 'tasks', child.id)!.status).toBe('done');
  });

  it('clearing the date of a closed task reopens it', () => {
    const s = setup();
    const a = s.add('a');
    s.ws = setTaskStatus(s.ctx, s.ws, a.id, 'done');
    s.ws = setCompletedAt(s.ctx, s.ws, a.id, null);
    expect(getEntity(s.ws, 'tasks', a.id)).toMatchObject({ status: 'open', completedAt: null });
  });
});

describe('progress', () => {
  it('rounds to 10s, and 100% completes an open task', () => {
    const s = setup();
    const task = s.add('paint');
    s.ws = setTaskProgress(s.ctx, s.ws, task.id, 43);
    expect(getEntity(s.ws, 'tasks', task.id)).toMatchObject({ progress: 40, status: 'open' });
    s.ws = setTaskProgress(s.ctx, s.ws, task.id, 100);
    expect(getEntity(s.ws, 'tasks', task.id)).toMatchObject({ progress: 100, status: 'done' });
  });
});

describe('pinning', () => {
  it('pins open tasks, subtasks too, oldest pin first, and lets go when they close', () => {
    const s = setup();
    const a = s.add('A');
    const b = s.add('B');
    const child = s.add('child', { parentId: a.id });
    s.ws = setPinned(s.ctx, s.ws, b.id, true);
    s.ws = setPinned(s.ctx, s.ws, a.id, true);
    const tasks = s.ws.entities.tasks;
    const split = pinnedFirst(tasks);
    expect(titles(split.pinned)).toEqual(['B', 'A']);
    // Pinned ones stay in their sections too (R-FB-118).
    expect(titles(split.rest)).toEqual(['A', 'B', 'child']);
    // A subtask pins as well (R-FB-85).
    s.ws = setPinned(s.ctx, s.ws, child.id, true);
    expect(titles(pinnedFirst(s.ws.entities.tasks).pinned)).toEqual(['B', 'A', 'child']);
    s.ws = setPinned(s.ctx, s.ws, child.id, false);

    s.ws = setTaskStatus(s.ctx, s.ws, b.id, 'done');
    expect(isPinned(getEntity(s.ws, 'tasks', b.id)!)).toBe(false);
    s.ws = setTaskStatus(s.ctx, s.ws, b.id, 'open');
    expect(isPinned(getEntity(s.ws, 'tasks', b.id)!)).toBe(false);
    s.ws = setPinned(s.ctx, s.ws, a.id, false);
    expect(pinnedFirst(s.ws.entities.tasks).pinned).toEqual([]);
  });
});

describe('placing a task between two others', () => {
  it('gives it an order between theirs, or just after the first when they share one', () => {
    const s = setup();
    const a = s.add('A');
    const b = s.add('B');
    const c = s.add('C');
    s.ws = placeBetween(s.ctx, s.ws, c.id, null, a.id);
    const order = (id: string) => getEntity(s.ws, 'tasks', id)!.order;
    expect(order(c.id) < order(a.id)).toBe(true);
    s.ws = placeBetween(s.ctx, s.ws, c.id, a.id, b.id);
    expect(order(a.id) < order(c.id) && order(c.id) < order(b.id)).toBe(true);
    s.ws = placeBetween(s.ctx, s.ws, a.id, b.id, null);
    expect(order(a.id) > order(b.id)).toBe(true);
    // Two neighbors with one key between them leave no room: just after the first.
    const same = { ...getEntity(s.ws, 'tasks', c.id)!, order: order(b.id) };
    s.ws = {
      ...s.ws,
      entities: {
        ...s.ws.entities,
        tasks: s.ws.entities.tasks.map((t) => (t.id === c.id ? same : t)),
      },
    };
    s.ws = placeBetween(s.ctx, s.ws, a.id, b.id, c.id);
    expect(order(a.id) > order(b.id)).toBe(true);
  });
});

describe('placing a pinned task among the pins', () => {
  it('moves its pin time between theirs, keeps it pinned, and leaves the unpinned alone', () => {
    const s = setup();
    const [a, b, c] = [s.add('A'), s.add('B'), s.add('C')];
    const loose = s.add('Loose');
    // Pinned at set times: A, then B, then C.
    const pinAt = (id: string, at: string) => {
      s.ws = {
        ...s.ws,
        entities: {
          ...s.ws.entities,
          tasks: s.ws.entities.tasks.map((t) => (t.id === id ? { ...t, pinnedAt: at } : t)),
        },
      };
    };
    pinAt(a.id, '2026-12-01T10:00:00.000Z');
    pinAt(b.id, '2026-12-01T11:00:00.000Z');
    pinAt(c.id, '2026-12-01T12:00:00.000Z');
    const shown = () => pinnedFirst(s.ws.entities.tasks).pinned.map((t) => t.title);
    // C to the top, then between A and B, then to the end.
    s.ws = placeAmongPins(s.ctx, s.ws, c.id, null, a.id);
    expect(shown()).toEqual(['C', 'A', 'B']);
    s.ws = placeAmongPins(s.ctx, s.ws, c.id, a.id, b.id);
    expect(shown()).toEqual(['A', 'C', 'B']);
    expect(getEntity(s.ws, 'tasks', c.id)!.pinnedAt).toBe('2026-12-01T10:30:00.000Z');
    s.ws = placeAmongPins(s.ctx, s.ws, a.id, b.id, null);
    expect(shown()).toEqual(['C', 'B', 'A']);
    expect([a, b, c].every((t) => isPinned(getEntity(s.ws, 'tasks', t.id)!))).toBe(true);
    // A task that isn't pinned stays unpinned.
    const before = s.ws;
    expect(placeAmongPins(s.ctx, s.ws, loose.id, null, b.id)).toBe(before);
  });
});

// Two devices that each move a task under the other end with both moves kept (each wrote its own
// task's parent), and a script can write the same: tasks that are each other's parent. Nothing may
// recurse on that for ever (it took every list view down), and they must stay in reach.
describe("tasks that are each other's parent", () => {
  function looped() {
    const s = setup();
    const a = s.add('A');
    const b = s.add('B', { parentId: a.id });
    const c = s.add('C', { parentId: b.id });
    const plain = s.add('Plain');
    s.ws = putEntity(s.ws, 'tasks', { ...getEntity(s.ws, 'tasks', a.id)!, parentId: c.id });
    return { ...s, ws: s.ws, a, b, c, plain };
  }

  it('do not send a walk down the tree round for ever', () => {
    const s = looped();
    expect(new Set(titles(descendants(s.ws, s.a.id)))).toEqual(new Set(['B', 'C']));
    expect(subtreeHeight(s.ws, s.a.id)).toBeLessThanOrEqual(3);
    expect(titles(subtaskTree(s.ws, s.a.id).map((node) => node.task))).toEqual(['B', 'C']);
    expect(titles(ancestors(s.ws, s.a.id))).toEqual(['B', 'C']);
    expect(() => [...s.ws.entities.tasks].sort(byDateThenOrder(s.ws))).not.toThrow();
  });

  it('show in their list, the one the loop closes on at the top level', () => {
    const s = looped();
    const shown = titles(listTasks(s.ws, s.inbox));
    expect(shown).toContain('Plain');
    // One of the three stands at the top with the other two under it, each shown once.
    const tops = shown.filter((title) => title !== 'Plain');
    expect(tops).toHaveLength(1);
    const top = [s.a, s.b, s.c].find((task) => task.title === tops[0])!;
    expect(new Set(titles(subtaskTree(s.ws, top.id).map((node) => node.task))).size).toBe(2);
  });
});
