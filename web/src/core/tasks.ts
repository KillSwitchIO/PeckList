// Task operations. Each takes a workspace and returns a new one; every write is HLC-stamped.

import { getEntity, isLive, putEntities, putEntity, requireEntity } from './collections.ts';
import { addDays, datePart, daysBetween, localTimeZone, timePart, todayIn } from './dates.ts';
import { followIntoTrash, followOutOfTrash } from './followTask.ts';
import { advance, fixedDays, formatRule, parseRule } from './recurrence.ts';
import { canEditList, canEditTask, canMoveTask } from './sharing.ts';
import { compareByOrder, compareOrderKeys, keyBetween } from './ordering.ts';
import {
  createEntity,
  isoNow,
  members,
  restore,
  setElement,
  softDelete,
  updateEntity,
  type OpContext,
  type Patch,
} from './ops.ts';
import type {
  DateTime,
  Due,
  Id,
  Priority,
  Reminder,
  Schedule,
  Task,
  TaskStatus,
  WorkspaceFile,
} from './types.ts';

export interface TaskInput {
  title: string;
  listId: Id;
  parentId?: Id | null;
  /** `user:<id>` / `group:<id>` principals to assign it to from the start. */
  assignees?: string[];
  notes?: string;
  priority?: Priority;
  schedule?: Schedule | null;
  due?: Due | null;
  tags?: Id[];
  /** Reminders it starts with (schema 12) */
  reminders?: Reminder[];
  /** How it repeats (RRULE text, PL-060) */
  recurrence?: string | null;
  /** Place directly after this sibling instead of at the end */
  afterId?: Id | null;
  /**
   * Its place among its siblings, worked out by a caller that makes thousands at once (an import):
   * finding the end of the list again for each one made a big import take minutes.
   */
  order?: string;
}

/** Subtask levels below a top-level task (R-TASK-03 asks for at least 3). */
export const MAX_SUBTASK_DEPTH = 5;

/** Live siblings in display order: same list and parent. (Sections were dropped: PL-011.) */
export function siblings(workspace: WorkspaceFile, listId: Id, parentId: Id | null): Task[] {
  return workspace.entities.tasks
    .filter(
      (task) =>
        isLive(task) &&
        task.listId === listId &&
        (parentId ? task.parentId === parentId : task.parentId === null),
    )
    .sort(compareByOrder);
}

/** All live descendants of a task, depth first. */
export function descendants(workspace: WorkspaceFile, id: Id, includeDeleted = false): Task[] {
  const result: Task[] = [];
  // Tasks that are each other's parent (two devices each moved one under the other) are each
  // met once: the walk does not go round.
  const seen = new Set<Id>([id]);
  const visit = (parentId: Id) => {
    for (const task of workspace.entities.tasks) {
      if (task.parentId === parentId && !seen.has(task.id) && (includeDeleted || isLive(task))) {
        seen.add(task.id);
        result.push(task);
        visit(task.id);
      }
    }
  };
  visit(id);
  return result;
}

function lastOrder(tasks: Task[]): string | null {
  return tasks.length ? tasks[tasks.length - 1]!.order : null;
}

/** Live ancestors, top-level task first, direct parent last. */
export function ancestors(workspace: WorkspaceFile, id: Id): Task[] {
  const chain: Task[] = [];
  let current = getEntity(workspace, 'tasks', id);
  // The task itself too: in a loop of parents it is not its own ancestor.
  const seen = new Set<Id>([id]);
  while (current?.parentId && !seen.has(current.parentId)) {
    seen.add(current.parentId);
    const parent = getEntity(workspace, 'tasks', current.parentId);
    if (!parent || !isLive(parent)) break;
    chain.unshift(parent);
    current = parent;
  }
  return chain;
}

/** How many levels below the top a task sits: 0 for a top-level task. */
export function taskDepth(workspace: WorkspaceFile, id: Id): number {
  return ancestors(workspace, id).length;
}

/** Levels of live subtasks under a task: 0 without subtasks. */
export function subtreeHeight(workspace: WorkspaceFile, id: Id): number {
  // `above`: the tasks on the way down to here, so a loop of parents ends where it closes.
  const below = (parentId: Id, above: Set<Id>): number => {
    let height = 0;
    for (const child of workspace.entities.tasks) {
      if (child.parentId === parentId && isLive(child) && !above.has(child.id)) {
        above.add(child.id);
        height = Math.max(height, 1 + below(child.id, above));
        above.delete(child.id);
      }
    }
    return height;
  };
  return below(id, new Set([id]));
}

/** The sibling just above a task, which an indent would nest it under. */
function previousSibling(workspace: WorkspaceFile, task: Task): Task | undefined {
  const peers = siblings(workspace, task.listId, task.parentId);
  const index = peers.findIndex((peer) => peer.id === task.id);
  return index > 0 ? peers[index - 1] : undefined;
}

export function canIndent(workspace: WorkspaceFile, id: Id): boolean {
  const task = requireEntity(workspace, 'tasks', id);
  const above = previousSibling(workspace, task);
  if (!above) return false;
  return taskDepth(workspace, above.id) + 1 + subtreeHeight(workspace, id) <= MAX_SUBTASK_DEPTH;
}

/** Nest a task (with its subtasks) under the sibling above it, as that sibling's last subtask. */
export function indentTask(ctx: OpContext, workspace: WorkspaceFile, id: Id): WorkspaceFile {
  if (!canIndent(workspace, id)) return workspace;
  const task = requireEntity(workspace, 'tasks', id);
  const above = previousSibling(workspace, task)!;
  return moveTask(ctx, workspace, id, { listId: task.listId, parentId: above.id });
}

/** Whether a task (with its subtasks) can become a subtask of `parentId`. */
export function canNestUnder(workspace: WorkspaceFile, id: Id, parentId: Id): boolean {
  if (id === parentId) return false;
  const parent = getEntity(workspace, 'tasks', parentId);
  const task = getEntity(workspace, 'tasks', id);
  if (!parent || !task || !isLive(parent) || parent.status !== 'open') return false;
  if (task.parentId === parentId) return false;
  if (descendants(workspace, id).some((child) => child.id === parentId)) return false;
  return taskDepth(workspace, parentId) + 1 + subtreeHeight(workspace, id) <= MAX_SUBTASK_DEPTH;
}

/** Make a task (with its subtasks) the last subtask of another task, in that task's list. */
export function nestUnder(
  ctx: OpContext,
  workspace: WorkspaceFile,
  id: Id,
  parentId: Id,
): WorkspaceFile {
  if (!canNestUnder(workspace, id, parentId)) throw new Error('cannot nest the task there');
  const parent = requireEntity(workspace, 'tasks', parentId);
  return moveTask(ctx, workspace, id, { listId: parent.listId, parentId });
}

/** Take a subtask out of its parents: it becomes a top-level task right after its old top task. */
export function detachTask(ctx: OpContext, workspace: WorkspaceFile, id: Id): WorkspaceFile {
  requireEntity(workspace, 'tasks', id);
  const top = ancestors(workspace, id)[0];
  if (!top) return workspace;
  return moveTask(ctx, workspace, id, {
    listId: top.listId,
    parentId: null,
    afterId: top.id,
  });
}

/** Move a subtask up a level, directly after its old parent. */
export function outdentTask(ctx: OpContext, workspace: WorkspaceFile, id: Id): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  if (!task.parentId) return workspace;
  const parent = requireEntity(workspace, 'tasks', task.parentId);
  return moveTask(ctx, workspace, id, {
    listId: parent.listId,
    parentId: parent.parentId,
    afterId: parent.id,
  });
}

export function createTask(
  ctx: OpContext,
  workspace: WorkspaceFile,
  input: TaskInput,
): { workspace: WorkspaceFile; task: Task } {
  const parent = input.parentId ? requireEntity(workspace, 'tasks', input.parentId) : null;
  const listId = parent?.listId ?? input.listId;
  const parentId = parent?.id ?? null;
  if (parent && taskDepth(workspace, parent.id) + 1 > MAX_SUBTASK_DEPTH) {
    throw new Error('subtasks are nested too deep');
  }
  const peers = input.order === undefined ? siblings(workspace, listId, parentId) : [];
  const afterIndex = input.afterId ? peers.findIndex((peer) => peer.id === input.afterId) : -1;
  const before = afterIndex >= 0 ? peers[afterIndex]!.order : null;
  const next = afterIndex >= 0 ? (peers[afterIndex + 1]?.order ?? null) : null;
  // Imported lists can hold two tasks with the same key: nothing fits between them, so the new
  // one goes just past both rather than failing.
  const order =
    input.order ??
    (before !== null
      ? keyBetween(before, next !== null && next > before ? next : null)
      : keyBetween(lastOrder(peers), null));
  let tags = {};
  // A subtask starts with its parent's tags (its list comes from the parent too).
  const tagIds = new Set([...(input.tags ?? []), ...(parent ? members(parent.tags) : [])]);
  for (const tag of tagIds) tags = setElement(ctx, tags, tag, true);
  const task = createEntity<Task>(ctx, {
    title: input.title.trim(),
    notes: clampNotes(input.notes ?? ''),
    listId,
    sectionId: null,
    parentId,
    order,
    status: 'open',
    completedAt: null,
    completedBy: null,
    priority: input.priority ?? 0,
    schedule: input.schedule ?? null,
    due: input.due ?? null,
    tags,
    assignees: (input.assignees ?? []).reduce(
      (set, principal) => setElement(ctx, set, principal, true),
      {} as Task['assignees'],
    ),
    blockedBy: {},
    recurrence: input.recurrence ?? null,
    progress: 0,
    ...(input.reminders?.length ? { reminders: input.reminders } : {}),
  });
  return { workspace: putEntity(workspace, 'tasks', task), task };
}

export function updateTask(
  ctx: OpContext,
  workspace: WorkspaceFile,
  id: Id,
  patch: Patch<Task>,
): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  const fitted =
    typeof patch.notes === 'string' ? { ...patch, notes: clampNotes(patch.notes) } : patch;
  return putEntity(workspace, 'tasks', updateEntity(ctx, task, fitted));
}

/**
 * The longest notes a task keeps (the schema's maxLength): every app that shows the task reads all
 * of them, links included, for everyone who opens it.
 */
export const MAX_NOTES_LENGTH = 100_000;

/** Notes cut to {@link MAX_NOTES_LENGTH}, never splitting a pair of UTF-16 units (an emoji). */
export function clampNotes(notes: string): string {
  if (notes.length <= MAX_NOTES_LENGTH) return notes;
  const last = notes.charCodeAt(MAX_NOTES_LENGTH - 1);
  return notes.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_NOTES_LENGTH - 1 : MAX_NOTES_LENGTH);
}

/**
 * Tasks with longer notes than the schema allows, cut so the data still opens: kept before the
 * limit (0.14.0), or from a server that kept them. Anything else comes back as it was.
 */
export function capStoredNotes(document: unknown): unknown {
  const entities = (document as { entities?: { tasks?: unknown } } | null)?.entities;
  const tasks = entities?.tasks;
  if (!Array.isArray(tasks)) return document;
  const over = (each: unknown) => {
    const notes = (each as { notes?: unknown } | null)?.notes;
    return typeof notes === 'string' && notes.length > MAX_NOTES_LENGTH;
  };
  if (!tasks.some(over)) return document;
  const capped = tasks.map((each: unknown) =>
    over(each)
      ? {
          ...(each as Record<string, unknown>),
          notes: clampNotes((each as { notes: string }).notes),
        }
      : each,
  );
  return { ...(document as Record<string, unknown>), entities: { ...entities, tasks: capped } };
}

/** Progress steps: 0 (none) to 100 percent, by 10. */
export const PROGRESS_STEPS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const;

/**
 * Set how far along a task is, rounded to the nearest 10 percent (0 clears it). Reaching 100
 * completes an open task.
 */
export function setTaskProgress(
  ctx: OpContext,
  workspace: WorkspaceFile,
  id: Id,
  percent: number,
): WorkspaceFile {
  const progress = Math.min(100, Math.max(0, Math.round(percent / 10) * 10));
  const updated = updateTask(ctx, workspace, id, { progress });
  return progress === 100 && requireEntity(updated, 'tasks', id).status === 'open'
    ? setTaskStatus(ctx, updated, id, 'done')
    : updated;
}

/**
 * Set a task's status. Completing a task also completes its open subtasks and stamps the
 * completion date, unless one is already set (users can set it themselves). Reopening clears it.
 */
export function setTaskStatus(
  ctx: OpContext,
  workspace: WorkspaceFile,
  id: Id,
  status: TaskStatus,
): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  const closing = status !== 'open';
  if (closing && task.status === 'open') {
    const repeated = repeatTask(ctx, workspace, task, status);
    if (repeated) return repeated;
  }
  const stamp = (target: Task, next: TaskStatus) =>
    updateEntity(ctx, target, {
      status: next,
      completedAt: next === 'open' ? null : (target.completedAt ?? isoNow(ctx)),
      completedBy: next === 'open' ? null : (target.completedBy ?? ctx.userId),
      // Done is done: a pinned task lets go of the top (reopening does not pin it again).
      ...(next !== 'open' && target.pinnedAt ? { pinnedAt: null } : {}),
    });
  const changed = [stamp(task, status)];
  if (closing) {
    for (const child of descendants(workspace, id)) {
      if (child.status === 'open') changed.push(stamp(child, status));
    }
  }
  return putEntities(workspace, 'tasks', changed);
}

/**
 * One occurrence of a repeating task closes (spec: PL-060), the way TickTick does it: a closed copy
 * stays in history, and the task itself moves on to its next date (start, end and due shift by the
 * same days, times kept) with its subtasks open again. Null when it does not repeat, has no date
 * to count from, or this was its last time (it then closes like any task).
 */
function repeatTask(
  ctx: OpContext,
  workspace: WorkspaceFile,
  task: Task,
  status: TaskStatus,
): WorkspaceFile | null {
  const rule = parseRule(task.recurrence);
  const anchor = task.schedule?.start ?? task.due?.at;
  if (!rule || !anchor) return null;
  // Completed on a chosen date (the task menu) or now.
  const doneAt = task.completedAt ?? isoNow(ctx);
  const doneOn = todayIn(localTimeZone(), Date.parse(doneAt));
  const step = advance(rule, datePart(anchor), doneOn);
  if (!step) return null;
  const days = daysBetween(datePart(anchor), step.date);
  const shift = (value: string) => {
    const time = timePart(value);
    const date = addDays(datePart(value), days);
    return time ? `${date}T${time}` : date;
  };
  const history = createEntity<Task>(ctx, {
    title: task.title,
    notes: task.notes,
    listId: task.listId,
    sectionId: null,
    parentId: task.parentId,
    order: task.order,
    status,
    completedAt: doneAt,
    completedBy: ctx.userId,
    priority: task.priority,
    schedule: task.schedule,
    due: task.due,
    tags: members(task.tags).reduce(
      (set, tag) => setElement(ctx, set, tag, true),
      {} as Task['tags'],
    ),
    assignees: members(task.assignees).reduce(
      (set, principal) => setElement(ctx, set, principal, true),
      {} as Task['assignees'],
    ),
    blockedBy: {},
    recurrence: null,
    progress: task.progress,
  });
  const moved = updateEntity(ctx, task, {
    schedule: task.schedule
      ? {
          ...task.schedule,
          start: shift(task.schedule.start),
          end: task.schedule.end ? shift(task.schedule.end) : null,
        }
      : null,
    due: task.due ? { ...task.due, at: shift(task.due.at) } : null,
    recurrence: formatRule(step.rule),
    progress: 0,
    completedAt: null,
  });
  const reopened = descendants(workspace, task.id)
    .filter((child) => child.status !== 'open')
    .map((child) =>
      updateEntity(ctx, child, { status: 'open', completedAt: null, completedBy: null }),
    );
  return putEntities(workspace, 'tasks', [history, moved, ...reopened]);
}

/**
 * Set or clear the completion date (an instant). Setting it on an open task completes the task
 * (with its open subtasks) on that date; clearing it on a done or won't-do task reopens it.
 */
export function setCompletedAt(
  ctx: OpContext,
  workspace: WorkspaceFile,
  id: Id,
  at: DateTime | null,
): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  if (at === null && task.status !== 'open') return setTaskStatus(ctx, workspace, id, 'open');
  const dated = updateTask(ctx, workspace, id, { completedAt: at });
  // Completing keeps the date just set (it only fills an empty one).
  return at !== null && task.status === 'open' ? setTaskStatus(ctx, dated, id, 'done') : dated;
}

export function toggleTaskDone(ctx: OpContext, workspace: WorkspaceFile, id: Id): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  return setTaskStatus(ctx, workspace, id, task.status === 'open' ? 'done' : 'open');
}

/** Move to the trash with all subtasks. */
export function deleteTask(ctx: OpContext, workspace: WorkspaceFile, id: Id): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  const all = [task, ...descendants(workspace, id)];
  const at = isoNow(ctx);
  // Their comments and files go with them (audit B5); a subtask already in the trash keeps its own.
  const going = new Set(all.filter((target) => target.deletedAt === null).map((each) => each.id));
  return followIntoTrash(
    ctx,
    putEntities(
      workspace,
      'tasks',
      all.map((target) => softDelete(ctx, target, at)),
    ),
    going,
    at,
  );
}

/** Restore from the trash, with the subtasks that were deleted together with it. */
export function restoreTask(ctx: OpContext, workspace: WorkspaceFile, id: Id): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  const wentAt = task.deletedAt;
  if (wentAt === null) return workspace;
  if (!canEditTask(workspace, ctx.userId, task)) return workspace;
  const together = descendants(workspace, id, true).filter(
    (child) => child.deletedAt === task.deletedAt,
  );
  let next = putEntities(
    workspace,
    'tasks',
    [task, ...together].map((target) => restore(ctx, target)),
  );
  // With the comments and files that went with them (audit B5).
  next = followOutOfTrash(
    ctx,
    next,
    [task, ...together].map((each) => ({ id: each.id, wentAt })),
  );
  // A restored subtask whose parent is still in the trash moves to the top level.
  if (task.parentId) {
    const parent = getEntity(next, 'tasks', task.parentId);
    if (!parent || !isLive(parent)) next = updateTask(ctx, next, id, { parentId: null });
  }
  // Its list went to the trash after it did (or is gone): back in that list it would be a live
  // task that shows nowhere, so it comes back to the Mess Drawer, its subtasks with it.
  const list = getEntity(next, 'lists', task.listId);
  const inbox = next.entities.lists.find((each) => each.isInbox && isLive(each));
  if ((!list || !isLive(list)) && inbox && inbox.id !== task.listId) {
    next = moveTask(ctx, next, id, { listId: inbox.id, parentId: null });
  }
  return next;
}

export interface MoveTarget {
  listId: Id;
  parentId?: Id | null;
  /** Place directly before this sibling; null or omitted with `afterId` omitted means the end. */
  beforeId?: Id | null;
  afterId?: Id | null;
}

/** Move a task (and its subtree) to a new list, parent and position. */
export function moveTask(
  ctx: OpContext,
  workspace: WorkspaceFile,
  id: Id,
  target: MoveTarget,
): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  const parentId = target.parentId ?? null;
  if (
    parentId === id ||
    (parentId && descendants(workspace, id).some((child) => child.id === parentId))
  ) {
    throw new Error('cannot move a task inside itself');
  }
  const parent = parentId ? requireEntity(workspace, 'tasks', parentId) : null;
  const listId = parent?.listId ?? target.listId;
  // Out of a list I can't edit (assigned to me there): it stays put, as the server would keep it.
  if (listId !== task.listId && !canMoveTask(workspace, ctx.userId, task)) return workspace;
  // Nor into a list I can only look at: the server would refuse it and it would be undone.
  if (listId !== task.listId && !canEditList(workspace, ctx.userId, listId)) return workspace;
  const peers = siblings(workspace, listId, parentId).filter((peer) => peer.id !== id);

  let before: string | null;
  let after: string | null;
  if (target.beforeId) {
    const index = peers.findIndex((peer) => peer.id === target.beforeId);
    if (index < 0) throw new Error(`sibling ${target.beforeId} not found`);
    after = peers[index]!.order;
    before = index > 0 ? peers[index - 1]!.order : null;
  } else if (target.afterId) {
    const index = peers.findIndex((peer) => peer.id === target.afterId);
    if (index < 0) throw new Error(`sibling ${target.afterId} not found`);
    before = peers[index]!.order;
    after = index < peers.length - 1 ? peers[index + 1]!.order : null;
  } else {
    before = lastOrder(peers);
    after = null;
  }
  // Two tasks can share a key (two devices adding to one list while offline): nothing fits
  // between them, so the task goes just past both, or just before both, rather than failing.
  if (before !== null && after !== null && before >= after) {
    if (target.beforeId) before = null;
    else after = peers.find((peer) => peer.order > before!)?.order ?? null;
  }

  // Nesting under a new parent adds the parent's tags, as if created there.
  const inherit = (target: Task): Task => {
    if (!parent || parent.id === task.parentId) return target;
    let tags = target.tags;
    for (const tag of members(parent.tags)) tags = setElement(ctx, tags, tag, true);
    return tags === target.tags ? target : { ...target, tags };
  };
  const moved = inherit(
    updateEntity(ctx, task, {
      listId,
      sectionId: null,
      parentId,
      order: keyBetween(before, after),
    }),
  );
  // Subtasks always follow their root task's list.
  const subtree = descendants(workspace, id).map((child) =>
    inherit(updateEntity(ctx, child, { listId, sectionId: null })),
  );
  return putEntities(workspace, 'tasks', [moved, ...subtree]);
}

export function setTaskTag(
  ctx: OpContext,
  workspace: WorkspaceFile,
  id: Id,
  tagId: Id,
  present: boolean,
): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  const tags = setElement(ctx, task.tags, tagId, present);
  return tags === task.tags ? workspace : putEntity(workspace, 'tasks', { ...task, tags });
}

/** Move tasks to start on `date`, keeping each task's time of day and range length. */
export function rescheduleTo(
  ctx: OpContext,
  workspace: WorkspaceFile,
  ids: Id[],
  date: string,
): WorkspaceFile {
  const changed = ids.flatMap((id) => {
    const task = requireEntity(workspace, 'tasks', id);
    // Only what I may change (Postpone on a list I can only look at): the rest stays as it is.
    if (!task.schedule || !canEditTask(workspace, ctx.userId, task)) return [];
    return [updateEntity(ctx, task, movedTo(task.schedule, date))];
  });
  return changed.length === 0 ? workspace : putEntities(workspace, 'tasks', changed);
}

/** A schedule moved to start on `date`, its time of day and range length kept. */
function movedTo(schedule: Schedule, date: string): Pick<Task, 'schedule'> {
  const shift = daysBetween(datePart(schedule.start), date);
  const move = (value: string) => addDays(datePart(value), shift) + value.slice(10);
  return {
    schedule: {
      ...schedule,
      start: move(schedule.start),
      end: schedule.end ? move(schedule.end) : null,
    },
  };
}

/** How near a weekly repeat's next date must be for Postpone to go there instead of to today. */
export const POSTPONE_SKIP_DAYS = 7;

/**
 * Where Postpone (the Overdue group's button) sends a task: today, times kept, unless it repeats
 * weekly on days of its own (every Tuesday, every other Mon and Thu) and its next date on or after
 * today is less than a week away. Then it goes there, so it never sits on a day it does not
 * repeat on, and the dates it passes (skipped ones and its count included) go as completing would
 * take them. A monthly or yearly one always goes to today, so a missed rent stays in front of you
 * however near the next one is; so does a plain interval (every 2 days, every! 2 weeks), which
 * counts on from there, and a series that has ended.
 */
export function postponeTarget(task: Task, today: string): { date: string; recurrence?: string } {
  const rule = parseRule(task.recurrence);
  // Weekly on days (or daily on some weekdays, which is the same thing).
  const weekly =
    rule !== null && (rule.freq === 'WEEKLY' || (rule.freq === 'DAILY' && !!rule.byDay?.length));
  if (!task.schedule || !rule || !weekly || !fixedDays(rule)) return { date: today };
  let date = datePart(task.schedule.start);
  let next = rule;
  while (date < today) {
    const step = advance(next, date, today);
    if (!step) return { date: today };
    date = step.date;
    next = step.rule;
  }
  if (daysBetween(today, date) >= POSTPONE_SKIP_DAYS) return { date: today };
  const recurrence = formatRule(next);
  return recurrence === task.recurrence ? { date } : { date, recurrence };
}

/** Postpone: each task to its `postponeTarget`. */
export function postponeTo(
  ctx: OpContext,
  workspace: WorkspaceFile,
  ids: Id[],
  today: string,
): WorkspaceFile {
  const changed = ids.map((id) => {
    const task = requireEntity(workspace, 'tasks', id);
    if (!task.schedule) return task;
    const target = postponeTarget(task, today);
    return updateEntity(ctx, task, {
      ...movedTo(task.schedule, target.date),
      ...(target.recurrence ? { recurrence: target.recurrence } : {}),
    });
  });
  return putEntities(workspace, 'tasks', changed);
}

/**
 * When a task (or any entity) last changed: the newest of its field clocks, which start with the
 * time of the write. Falls back to when it was made.
 */
export function lastChangedAt(entity: { createdAt: string; _hlc: Record<string, string> }): string {
  let latest = entity.createdAt;
  for (const clock of Object.values(entity._hlc)) {
    const at = clock.slice(0, 24);
    if (at > latest) latest = at;
  }
  return latest;
}

/** Whether a task shows in its views' Pinned group: an open top-level task someone pinned. */
export function isPinned(task: Task): boolean {
  return Boolean(task.pinnedAt) && task.status === 'open';
}

/**
 * Pin a task to the top of its views, or let it go (spec: PL-089). A pinned subtask goes to the
 * top of the views that list it on its own, and of its list's Pinned group (R-FB-85).
 */
export function setPinned(
  ctx: OpContext,
  workspace: WorkspaceFile,
  id: Id,
  pinned: boolean,
): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  if (pinned === isPinned(task)) return workspace;
  return putEntity(
    workspace,
    'tasks',
    updateEntity(ctx, task, { pinnedAt: pinned ? isoNow(ctx) : null }),
  );
}

/**
 * Put a task between two others in the own order, as a view shows it (a day in Upcoming, Today):
 * a drop within its own group (R-FB-75). Either side may be null (the group's start or end).
 */
export function placeBetween(
  ctx: OpContext,
  workspace: WorkspaceFile,
  id: Id,
  after: Id | null,
  before: Id | null,
): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  const low = after ? (getEntity(workspace, 'tasks', after)?.order ?? null) : null;
  let high = before ? (getEntity(workspace, 'tasks', before)?.order ?? null) : null;
  // Neighbors with the same key (or out of order) leave no room between: just after the first.
  if (low !== null && high !== null && compareOrderKeys(low, high) >= 0) high = null;
  const order = keyBetween(low, high);
  return putEntity(workspace, 'tasks', updateEntity(ctx, task, { order }));
}

/**
 * Put a pinned task between two others in the Pinned group, which shows the oldest pin first
 * (PL-089): its pin time moves between theirs, and it stays pinned. Either side may be null (the
 * group's start or end).
 */
export function placeAmongPins(
  ctx: OpContext,
  workspace: WorkspaceFile,
  id: Id,
  after: Id | null,
  before: Id | null,
): WorkspaceFile {
  const task = requireEntity(workspace, 'tasks', id);
  if (!isPinned(task)) return workspace;
  const pinTime = (other: Id | null): number | null => {
    const at = other ? getEntity(workspace, 'tasks', other)?.pinnedAt : null;
    return at ? Date.parse(at) : null;
  };
  const low = pinTime(after);
  const high = pinTime(before);
  let at: number;
  if (low !== null && high !== null) {
    // Pins a millisecond apart leave no room between: level with the first.
    at = high - low > 1 ? Math.floor((low + high) / 2) : low;
  } else if (low !== null) {
    // The end: pinned now, as a new pin would be (after the last, whatever the clock says).
    at = Math.max(low + 1, Date.parse(isoNow(ctx)));
  } else if (high !== null) {
    at = high - 1;
  } else {
    return workspace;
  }
  const pinnedAt = new Date(at).toISOString();
  if (pinnedAt === task.pinnedAt) return workspace;
  return putEntity(workspace, 'tasks', updateEntity(ctx, task, { pinnedAt }));
}

/**
 * A view's pinned tasks (oldest pin first), for the Pinned group on top, and all its tasks in
 * their order: a pinned task also stays in the section it belongs to (R-FB-118).
 */
export function pinnedFirst(tasks: readonly Task[]): { pinned: Task[]; rest: Task[] } {
  const pinned = tasks
    .filter(isPinned)
    .sort((a, b) => (a.pinnedAt ?? '').localeCompare(b.pinnedAt ?? ''));
  return { pinned, rest: [...tasks] };
}
