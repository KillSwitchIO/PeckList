// Dragging tasks in a list (spec: PL-014). The task and its subtasks lift out of the list, and the
// rows part to open a slot where it will land (Ben, 2026-12-06: the card covered the old line),
// indented to the depth it will take ("kicked over" under its new parent), while a card follows
// the pointer. Where letting go changes nothing, the slot goes back to where the task was. A
// Cancel circle in the Undo spot puts it back; Escape does too.
// Drop zones and rows are found through data attributes, so rows need no registering:
// `data-drag-zone` on the list's rows (with `data-list`), `data-drag-row`
// and `data-depth` on each row, `data-drop-list` on sidebar lists that take a dropped task.
//
// Where things are is measured once as the drag starts, as the page would be without the lifted
// rows and without the slot (nothing moves under the pointer while it decides), and again if rows
// come or go. The slot is padding on the row it opens above, so the page around it makes room.

import CloseRounded from '@mui/icons-material/CloseRounded';
import { Box, Paper, Typography } from '@mui/material';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { getEntity } from '../../../core/collections.ts';
import { projectDrop, type Drop, type DragRow } from '../../../core/taskDrag.ts';
import {
  canNestUnder,
  descendants,
  moveTask,
  placeAmongPins,
  placeBetween,
} from '../../../core/tasks.ts';
import { dropIntoGroup, leavingPinned, type GroupTarget } from '../../../core/groupDrop.ts';
import { localTimeZone } from '../../../core/dates.ts';
import type { Id, Task } from '../../../core/types.ts';
import { t } from '../../i18n/i18n.ts';
import { listName } from '../../lists/listName.ts';
import { useApply, useWorkspace } from '../../store/hooks.ts';
import { UNDO_SPOT } from '../undoSpot.ts';
import {
  DRAG_HOLD_MS,
  DRAG_INDENT,
  DRAG_START_PX,
  DragContext,
  type DragApi,
} from './dragContext.ts';
import { ownEvent } from '../../hooks/ownEvent.ts';

const START_PX = DRAG_START_PX;
const HOLD_MS = DRAG_HOLD_MS;
/** The middle of a row (this share of its height off each edge) drops onto it: a subtask. */
const ONTO_EDGE = 0.3;
/** The Cancel circle takes a pointer this far outside its edge too. */
const CANCEL_REACH = 16;
const CANCEL_SIZE = 48;
const PART = 'padding-top 150ms ease, padding-bottom 150ms ease';

/** Heights in the page (top of the page = 0), as it would be without the lifted rows or a slot. */
interface Place {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

interface RowPlace extends Place {
  el: HTMLElement;
  id: Id;
  depth: number;
}

interface ZonePlace extends Place {
  el: HTMLElement;
  /** Its rows that can be dropped among, in order, without the lifted ones */
  rows: RowPlace[];
}

/** A slot opening above this row (null: at the end of the zone), the task's row at this depth. */
interface Slot {
  zone: ZonePlace;
  before: RowPlace | null;
  depth: number;
  /** Where the task was: letting go here changes nothing */
  home: boolean;
}

interface Active {
  id: Id;
  title: string;
  depth: number;
  hidden: Set<Id>;
  x: number;
  y: number;
  /** The group it was dragged out of, if its rows stand for one */
  from?: GroupTarget;
  /** The rows it was dragged out of: a new place among them, even where nothing drops (Overdue) */
  zone: Element | null;
  /** Where its row was, for the card that follows the finger and the slot's height */
  row: { left: number; width: number; height: number; grab: number };
}

type Landing =
  | (Drop & { listId: Id; onto?: Id })
  | { group: GroupTarget }
  /**
   * A new place within its own group: between these two (null: the group's start or end). In
   * Pinned, a new place among the pins.
   */
  | { reorder: { after: Id | null; before: Id | null }; pins?: boolean };

/** The group a zone stands for: null for a list's own order, or a zone that takes no drops. */
function groupOf(zone: Element): GroupTarget | null {
  const { dropKind, dropValue, dropUntil } = (zone as HTMLElement).dataset;
  if (!dropKind || dropKind === 'none' || dropValue === undefined) return null;
  return {
    kind: dropKind as GroupTarget['kind'],
    value: dropValue,
    ...(dropUntil ? { until: dropUntil } : {}),
  };
}

const EMPTY = new Set<Id>();

/**
 * The zones and their rows as the page would be with the lifted rows gone: everything below a
 * lifted row moves up by its height. `offset` is how far the page is scrolled.
 */
function measure(root: Element, hidden: ReadonlySet<Id>, offset: number): ZonePlace[] {
  const lifted = [...root.querySelectorAll<HTMLElement>('[data-drag-row]')]
    .filter((row) => hidden.has(row.dataset.dragRow!))
    .map((row) => row.getBoundingClientRect());
  const pull = (y: number) =>
    lifted.reduce((sum, box) => (box.bottom <= y + 0.5 ? sum + box.height : sum), 0);
  return [...root.querySelectorAll<HTMLElement>('[data-drag-zone]')].map((zone) => {
    const box = zone.getBoundingClientRect();
    return {
      el: zone,
      top: box.top - pull(box.top) + offset,
      bottom: box.bottom - pull(box.bottom) + offset,
      left: box.left,
      right: box.right,
      rows: [...zone.querySelectorAll<HTMLElement>('[data-drag-row]')]
        .filter((row) => !hidden.has(row.dataset.dragRow!))
        .map((row) => {
          const at = row.getBoundingClientRect();
          const top = at.top - pull(at.top) + offset;
          return {
            el: row,
            id: row.dataset.dragRow!,
            depth: Number(row.dataset.depth ?? 0),
            top,
            bottom: top + at.height,
            left: at.left,
            right: at.right,
          };
        }),
    };
  });
}

/**
 * The zone at a height (even one that takes no drops: then nothing lands), else the nearest one
 * that takes drops.
 */
function zoneAt(zones: ZonePlace[], y: number): ZonePlace | null {
  let best: ZonePlace | null = null;
  let distance = Infinity;
  for (const zone of zones) {
    const away = y < zone.top ? zone.top - y : y > zone.bottom ? y - zone.bottom : 0;
    if (away === 0) return zone;
    // Rows there drag out, nothing drops in.
    if (zone.el.dataset.dropKind === 'none') continue;
    if (away < distance) {
      distance = away;
      best = zone;
    }
  }
  return best;
}

/** Where a slot opens: padding above the row it comes before, or under the zone's last row. */
function slotElement(slot: Slot): { el: HTMLElement; side: 'paddingTop' | 'paddingBottom' } {
  if (slot.before) return { el: slot.before.el, side: 'paddingTop' };
  const last = slot.zone.rows[slot.zone.rows.length - 1];
  return last ? { el: last.el, side: 'paddingBottom' } : { el: slot.zone.el, side: 'paddingTop' };
}

/** The height in the page where a slot opens. */
function slotTop(slot: Slot): number {
  return slot.before?.top ?? slot.zone.rows[slot.zone.rows.length - 1]?.bottom ?? slot.zone.top;
}

/** The nearest ancestor that scrolls up and down, or null for the window. */
function scrollParent(element: HTMLElement | null): HTMLElement | null {
  for (let at = element?.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if ((overflowY === 'auto' || overflowY === 'scroll') && at.scrollHeight > at.clientHeight) {
      return at;
    }
  }
  return null;
}

const reducedMotion = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Near the top or bottom edge, the page scrolls this far a frame at most, faster nearer. */
const EDGE_PX = 64;
const SCROLL_STEP = 18;

interface Shown {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * Lets the task rows inside drag: up and down to reorder, right to nest under
 * the task above, left to outdent, or onto a list in the sidebar to move it there.
 */
export function TaskDragProvider({
  children,
  onReorder,
}: {
  children: ReactNode;
  /** After a task is put in a new place in a list's order (a list sorted otherwise switches to it) */
  onReorder?: () => void;
}) {
  const workspace = useWorkspace();
  const apply = useApply();
  const root = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  // The slot as drawn (a dashed box in the gap), with whether it is the task's old place.
  const [slotBox, setSlotBox] = useState<(Shown & { home: boolean }) | null>(null);
  const [onto, setOnto] = useState<Shown | null>(null);
  // A group the task would go into (its whole box outlined).
  const [groupBox, setGroupBox] = useState<Shown | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const cancelHot = useRef(false);
  const cancelTarget = useRef<HTMLDivElement | null>(null);
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const drop = useRef<Landing | null>(null);
  const reordered = useRef(onReorder);
  useEffect(() => {
    reordered.current = onReorder;
  });
  const hoverList = useRef<HTMLElement | null>(null);
  const swallowClick = useRef(false);
  /**
   * The click a drop or a hold may send is not a tap on the task; but a phone often sends none,
   * so the next real tap must not be eaten: only right after.
   */
  const swallowSoon = useCallback(() => {
    swallowClick.current = true;
    setTimeout(() => {
      swallowClick.current = false;
    }, 350);
  }, []);
  // Latest workspace for the window listeners.
  const latest = useRef(workspace);
  useEffect(() => {
    latest.current = workspace;
  }, [workspace]);

  // The page as measured, the scroller it moves in, where the task was, and what this drag has
  // changed on the rows (to put back when it ends).
  const zones = useRef<ZonePlace[]>([]);
  const stale = useRef(false);
  const scroller = useRef<HTMLElement | null>(null);
  const home = useRef<{ zone: Element | null; before: Id | null }>({ zone: null, before: null });
  const touched = useRef(new Set<HTMLElement>());
  const opened = useRef<{ el: HTMLElement; side: 'paddingTop' | 'paddingBottom' } | null>(null);
  const slot = useRef<Slot | null>(null);

  const scrolled = () => (scroller.current?.scrollTop ?? 0) + window.scrollY;

  const lift = (current: Active) => {
    for (const row of root.current?.querySelectorAll<HTMLElement>('[data-drag-row]') ?? []) {
      if (!current.hidden.has(row.dataset.dragRow!)) continue;
      row.style.height = '0px';
      row.style.overflow = 'hidden';
      touched.current.add(row);
    }
  };

  /** Everything this drag changed on the rows, put back at once (no sliding). */
  const restore = () => {
    for (const el of touched.current) {
      el.style.transition = '';
      el.style.paddingTop = '';
      el.style.paddingBottom = '';
      el.style.height = '';
      el.style.overflow = '';
    }
    touched.current.clear();
    opened.current = null;
    slot.current = null;
  };

  /** Opens the slot there (the rows part), or closes it (null). */
  const place = (current: Active, next: Slot | null, slide = true) => {
    const where = next ? slotElement(next) : null;
    const was = opened.current;
    const same = was && where && was.el === where.el && was.side === where.side;
    const transition = slide && !reducedMotion() ? PART : 'none';
    if (was && !same) {
      was.el.style.transition = transition;
      was.el.style[was.side] = '';
    }
    if (where && !same) {
      where.el.style.transition = transition;
      where.el.style[where.side] = `${current.row.height}px`;
      touched.current.add(where.el);
    }
    opened.current = where;
    slot.current = next;
    if (!next) return setSlotBox(null);
    const top = slotTop(next) - scrolled();
    const left = next.zone.left + 8 + next.depth * DRAG_INDENT;
    setSlotBox({
      top: top + 3,
      left,
      width: Math.max(40, next.zone.right - left - 8),
      height: Math.max(8, current.row.height - 6),
      home: next.home,
    });
  };

  /** The page as measured, again if rows came or went since. */
  const placesNow = (current: Active) => {
    if (stale.current && root.current) {
      stale.current = false;
      const was = slot.current;
      restore();
      zones.current = measure(root.current, current.hidden, scrolled());
      lift(current);
      // The same slot in the new rows, without sliding (the rows already stand there).
      if (was) {
        const zone = zones.current.find((each) => each.el === was.zone.el);
        const before = was.before && zone?.rows.find((row) => row.id === was.before!.id);
        if (zone && before !== undefined) {
          place(current, { ...was, zone, before: before ?? null }, false);
        }
      }
    }
    return zones.current;
  };

  /** The slot where the task was: letting go there changes nothing. */
  const homeSlot = (current: Active): Slot | null => {
    const zone = zones.current.find((each) => each.el === home.current.zone);
    if (!zone) return null;
    const before = zone.rows.find((row) => row.id === home.current.before) ?? null;
    return { zone, before, depth: current.depth, home: true };
  };

  const setHover = (element: HTMLElement | null) => {
    if (hoverList.current === element) return;
    hoverList.current?.classList.remove('drop-hover');
    element?.classList.add('drop-hover');
    hoverList.current = element;
  };

  const overCancel = (x: number, y: number) => {
    const box = cancelTarget.current?.getBoundingClientRect();
    if (!box) return false;
    const reach = Math.min(box.width, box.height) / 2 + CANCEL_REACH;
    return Math.hypot(x - (box.left + box.width / 2), y - (box.top + box.height / 2)) <= reach;
  };

  const track = useCallback((current: Active, x: number, y: number) => {
    setPointer({ x, y });
    lastPoint.current = { x, y };
    const all = placesNow(current);
    const offset = scrolled();
    // Where the pointer is on the page as measured: over the open slot, at its top; below it,
    // up by its height.
    const open = slot.current;
    const page = y + offset;
    const openTop = open ? slotTop(open) : 0;
    // Where a box as measured shows on screen: below the open slot, down by its height.
    const shown = (box: Place): Shown => {
      const down = (v: number) => (open && v >= openTop ? v + current.row.height : v);
      const top = down(box.top);
      const bottom = open && box.bottom > openTop ? box.bottom + current.row.height : box.bottom;
      return {
        top: top - offset,
        left: box.left,
        width: box.right - box.left,
        height: bottom - top,
      };
    };
    /**
     * Onto a task or into another group, the slot stays open where it is, empty: closing it
     * would move the rows under the pointer (the task aimed at slides up a row), and the drop
     * would go to whatever row is there instead (0.18.0, Ben: no dragging into or out of
     * subtasks).
     */
    const hold = () => setSlotBox(null);
    const at = !open
      ? page
      : page < openTop
        ? page
        : page < openTop + current.row.height
          ? openTop
          : page - current.row.height;
    const nothing = (back: boolean) => {
      setOnto(null);
      setGroupBox(null);
      drop.current = null;
      place(current, back ? homeSlot(current) : null);
    };
    // Onto Cancel: the task goes back where it was.
    const cancel = overCancel(x, y);
    cancelHot.current = cancel;
    setCancelling(cancel);
    if (cancel) {
      setHover(null);
      return nothing(true);
    }
    const target = document.elementFromPoint?.(x, y)?.closest<HTMLElement>('[data-drop-list]');
    setHover(target ?? null);
    // Over a list in the sidebar, the task leaves this one: no slot.
    if (target || !root.current) return nothing(!target);
    const zone = zoneAt(all, at);
    if (!zone) return nothing(true);
    const rows = zone.rows;
    const group = groupOf(zone.el);
    const takesNothing = zone.el.dataset.dropKind === 'none';
    if (group || takesNothing) {
      // Its own rows (Overdue too, which takes no drops), or another zone of its own group: a new
      // place among its top rows (R-FB-75), its date or pin as it is. In Pinned, among the pins.
      const same =
        zone.el === current.zone ||
        (group !== null &&
          current.from?.kind === group.kind &&
          current.from.value === group.value &&
          current.from.until === group.until);
      if (same) {
        if (current.depth !== 0) return nothing(true);
        const top = rows.filter((row) => row.depth === 0);
        const index = top.filter((row) => (row.top + row.bottom) / 2 < at).length;
        setOnto(null);
        setGroupBox(null);
        drop.current = {
          reorder: { after: top[index - 1]?.id ?? null, before: top[index]?.id ?? null },
          ...(group?.kind === 'pin' ? { pins: true } : {}),
        };
        place(current, { zone, before: top[index] ?? null, depth: 0, home: false });
        return;
      }
      // Another group that takes nothing (Overdue): letting go here changes nothing.
      if (!group) return nothing(true);
      // A group that isn't its own: the task takes its value, so the whole group lights up (no
      // place within it).
      setOnto(null);
      hold();
      drop.current = { group };
      setGroupBox(shown(zone));
      return;
    }
    setGroupBox(null);
    // Over the middle of a row that can take it: onto that task, as its last subtask.
    const over = rows.find(
      (row) =>
        at >= row.top + (row.bottom - row.top) * ONTO_EDGE &&
        at <= row.bottom - (row.bottom - row.top) * ONTO_EDGE,
    );
    if (over && canNestUnder(latest.current, current.id, over.id)) {
      drop.current = {
        depth: over.depth + 1,
        target: {
          listId: zone.el.dataset.list!,
          parentId: over.id,
        },
        listId: zone.el.dataset.list!,
        onto: over.id,
      };
      hold();
      setOnto(shown(over));
      return;
    }
    setOnto(null);
    const index = rows.filter((row) => (row.top + row.bottom) / 2 < at).length;
    const listId = zone.el.dataset.list!;
    const wanted = current.depth + Math.round((x - current.x) / DRAG_INDENT);
    const projected = projectDrop(
      latest.current,
      current.id,
      listId,
      rows.map((row): DragRow => ({ id: row.id, depth: row.depth })),
      index,
      wanted,
    );
    drop.current = { ...projected, listId };
    place(current, { zone, before: rows[index] ?? null, depth: projected.depth, home: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers read refs only
  }, []);

  const ended = useRef<Active | null>(null);
  const finish = useCallback(
    (current: Active, commit: boolean) => {
      // A finger ends a drag twice (pointerup, then touchend): once is enough.
      if (ended.current === current) return;
      ended.current = current;
      // Let go on Cancel: back where it was.
      if (cancelHot.current) commit = false;
      cancelHot.current = false;
      const listTarget = hoverList.current?.dataset.dropList;
      setHover(null);
      // The rows close up as the task lands: in the same frame, so nothing jumps.
      restore();
      setActive(null);
      setSlotBox(null);
      setOnto(null);
      setGroupBox(null);
      setCancelling(false);
      setPointer(null);
      lastPoint.current = null;
      swallowSoon();
      const landing = drop.current;
      drop.current = null;
      if (!commit) return;
      if (listTarget) {
        const list = getEntity(latest.current, 'lists', listTarget);
        apply(
          (ctx, ws) =>
            moveTask(ctx, leavingPinned(ctx, ws, current.id, current.from), current.id, {
              listId: listTarget,
              parentId: null,
            }),
          t('undo.movedTo', { list: list ? listName(list, latest.current) : '' }),
        );
      } else if (landing && 'reorder' in landing) {
        const { after, before } = landing.reorder;
        const placeIt = landing.pins ? placeAmongPins : placeBetween;
        apply((ctx, ws) => placeIt(ctx, ws, current.id, after, before), t('undo.moved'));
      } else if (landing && 'group' in landing) {
        apply(
          (ctx, ws) =>
            dropIntoGroup(
              ctx,
              landing.group.kind === 'pin' ? ws : leavingPinned(ctx, ws, current.id, current.from),
              current.id,
              landing.group,
              current.from,
              localTimeZone(),
            ),
          t('undo.moved'),
        );
      } else if (landing?.onto) {
        const parent = getEntity(latest.current, 'tasks', landing.onto);
        apply(
          (ctx, ws) =>
            moveTask(
              ctx,
              leavingPinned(ctx, ws, current.id, current.from),
              current.id,
              landing.target,
            ),
          t('undo.nested', { title: parent?.title || t('task.untitled') }),
        );
      } else if (landing) {
        apply(
          (ctx, ws) =>
            moveTask(
              ctx,
              leavingPinned(ctx, ws, current.id, current.from),
              current.id,
              landing.target,
            ),
          t('undo.moved'),
        );
        reordered.current?.();
      }
    },

    [apply, swallowSoon],
  );

  // While dragging, the whole window follows the pointer; Escape calls it off. Set up as the
  // drag starts (a layout effect after a synchronous render): no move in between is lost.
  useLayoutEffect(() => {
    if (!active) return;
    const move = (event: PointerEvent) => {
      event.preventDefault();
      track(active, event.clientX, event.clientY);
    };
    const up = () => finish(active, true);
    // Phones may hand a held finger over to the browser (a pointercancel) and go on with touch
    // events only: follow those too, so the drag carries on.
    const cancelled = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') finish(active, false);
    };
    const touchMove = (event: TouchEvent) => {
      event.preventDefault();
      const finger = event.touches[0];
      if (finger) track(active, finger.clientX, finger.clientY);
    };
    const touchEnd = () => finish(active, true);
    const touchCancel = () => finish(active, false);
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish(active, false);
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancelled);
    window.addEventListener('keydown', key, true);
    // A finger dragging a task moves the task, not the page.
    document.addEventListener('touchmove', touchMove, { passive: false });
    document.addEventListener('touchend', touchEnd);
    document.addEventListener('touchcancel', touchCancel);
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';
    // The slot opening above the rows on screen must not scroll the page to keep them still.
    const box = scroller.current;
    if (box) box.style.overflowAnchor = 'none';
    document.documentElement.style.overflowAnchor = 'none';
    // Rows that come or go (a sync) are measured again.
    const watch =
      typeof MutationObserver === 'function' && root.current
        ? new MutationObserver(() => {
            stale.current = true;
          })
        : null;
    if (watch && root.current) watch.observe(root.current, { childList: true, subtree: true });
    // Near the top or bottom, the page scrolls on, so tasks off screen can be reached.
    let frame = requestAnimationFrame(function edge() {
      const point = lastPoint.current;
      if (point) {
        const edges = box ? box.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
        const fromTop = point.y - edges.top;
        const fromBottom = edges.bottom - point.y;
        const by =
          fromTop < EDGE_PX
            ? -Math.ceil(((EDGE_PX - fromTop) / EDGE_PX) * SCROLL_STEP)
            : fromBottom < EDGE_PX
              ? Math.ceil(((EDGE_PX - fromBottom) / EDGE_PX) * SCROLL_STEP)
              : 0;
        if (by !== 0) {
          if (box) box.scrollBy(0, by);
          else window.scrollBy(0, by);
          track(active, point.x, point.y);
        }
      }
      frame = requestAnimationFrame(edge);
    });
    return () => {
      cancelAnimationFrame(frame);
      watch?.disconnect();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancelled);
      window.removeEventListener('keydown', key, true);
      document.removeEventListener('touchmove', touchMove);
      document.removeEventListener('touchend', touchEnd);
      document.removeEventListener('touchcancel', touchCancel);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (box) box.style.overflowAnchor = '';
      document.documentElement.style.overflowAnchor = '';
    };
  }, [active, track, finish]);

  // A list that goes away mid-drag (another page) leaves its rows as they were.

  useEffect(() => () => restore(), []);

  const begin = useCallback((task: Task, depth: number, x: number, y: number, source: Element) => {
    const hidden = new Set<Id>([
      task.id,
      ...descendants(latest.current, task.id).map((each) => each.id),
    ]);
    const ownRow = source.closest<HTMLElement>('[data-drag-row]');
    const rowBox = (ownRow ?? source).getBoundingClientRect();
    const zone = source.closest('[data-drag-zone]');
    const from = zone ? groupOf(zone) : null;
    const current: Active = {
      id: task.id,
      title: task.title || t('task.untitled'),
      depth,
      hidden,
      x,
      y,
      ...(from ? { from } : {}),
      zone,
      row: { left: rowBox.left, width: rowBox.width, height: rowBox.height, grab: y - rowBox.top },
    };
    scroller.current = scrollParent(root.current);
    if (root.current) zones.current = measure(root.current, hidden, scrolled());
    stale.current = false;
    // Where it was: before the first row after it that stays.
    const own = zones.current.find((each) => each.el === zone);
    home.current = {
      zone,
      before:
        (ownRow &&
          own?.rows.find(
            (row) => ownRow.compareDocumentPosition(row.el) & Node.DOCUMENT_POSITION_FOLLOWING,
          )?.id) ??
        null,
    };
    flushSync(() => setActive(current));
    // It lifts out, and its place stays open as the slot (no sliding: nothing has moved yet).
    lift(current);
    place(current, homeSlot(current), false);
    return current;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers read refs only
  }, []);

  const api = useMemo<DragApi>(
    () => ({
      dimmed: active?.hidden ?? EMPTY,
      gesture: (task, depth) => ({
        onPointerDown: (event) => {
          // A press in a popup the row opened (its date picker) never drags the row.
          if (event.button !== 0 || active || !ownEvent(event)) return;
          // A hold on the checkbox opens the task menu (its own long press); the rest of the row,
          // its date, tags, marks and subtask toggle included, drags.
          if ((event.target as Element).closest('[data-row-checkbox]')) return;
          const startX = event.clientX;
          const startY = event.clientY;
          const source = event.currentTarget;
          const touch = event.pointerType === 'touch';
          let armed = !touch;
          let started = false;
          const hold = touch
            ? setTimeout(() => {
                armed = true;
                navigator.vibrate?.(10);
              }, HOLD_MS)
            : null;
          const cleanup = () => {
            if (hold) clearTimeout(hold);
            document.removeEventListener('touchmove', touchMove);
            document.removeEventListener('touchend', up);
            document.removeEventListener('touchcancel', cleanup);
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', cancel);
          };
          const step = (x: number, y: number) => {
            const far = Math.hypot(x - startX, y - startY) >= START_PX;
            if (!far) return;
            // A finger moving before the hold is a scroll, not a drag.
            if (!armed) {
              cleanup();
              return;
            }
            started = true;
            cleanup();
            track(begin(task, depth, startX, startY, source), x, y);
          };
          const move = (moved: PointerEvent) => step(moved.clientX, moved.clientY);
          // Touch events as well: once the hold has armed a drag, a finger moving must not
          // scroll the page, and they go on where a phone cancels the pointer.
          const touchMove = (touchEvent: TouchEvent) => {
            if (armed) touchEvent.preventDefault();
            const finger = touchEvent.touches[0];
            if (finger) step(finger.clientX, finger.clientY);
          };
          const up = () => {
            cleanup();
            // A held finger let go without moving: nothing (and not a tap that opens the task,
            // its date picker or its subtasks).
            if (touch && armed && !started) swallowSoon();
          };
          // A phone may cancel a held finger's pointer: its touch events carry on.
          const cancel = () => {
            if (!(touch && armed)) cleanup();
          };
          if (touch) {
            document.addEventListener('touchmove', touchMove, { passive: false });
            document.addEventListener('touchend', up);
            document.addEventListener('touchcancel', cleanup);
          }
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
          window.addEventListener('pointercancel', cancel);
        },
        onClickCapture: (event) => {
          if (!swallowClick.current) return;
          swallowClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        },
      }),
    }),
    [active, begin, track, swallowSoon],
  );

  return (
    <DragContext.Provider value={api}>
      <Box ref={root}>{children}</Box>
      {active &&
        createPortal(
          <>
            {groupBox && (
              <Box
                data-testid="drop-group"
                aria-hidden
                sx={{
                  position: 'fixed',
                  top: groupBox.top - 2,
                  left: groupBox.left - 2,
                  width: groupBox.width + 4,
                  height: Math.max(36, groupBox.height + 4),
                  border: 2,
                  borderStyle: 'dashed',
                  borderColor: 'primary.main',
                  borderRadius: 2,
                  bgcolor: (theme) => `${theme.palette.primary.main}14`,
                  pointerEvents: 'none',
                  zIndex: (theme) => theme.zIndex.tooltip,
                }}
              />
            )}
            {onto && (
              <Box
                data-testid="drop-onto"
                aria-hidden
                sx={{
                  position: 'fixed',
                  top: onto.top,
                  left: onto.left,
                  width: onto.width,
                  height: onto.height,
                  border: 2,
                  borderColor: 'primary.main',
                  borderRadius: 2,
                  pointerEvents: 'none',
                  zIndex: (theme) => theme.zIndex.tooltip,
                }}
              />
            )}
            {slotBox && (
              // The gap the rows open where it will land (or, where nothing lands, where it was).
              <Box
                data-testid={slotBox.home ? 'drop-home' : 'drop-slot'}
                aria-hidden
                sx={{
                  position: 'fixed',
                  top: slotBox.top,
                  left: slotBox.left,
                  width: slotBox.width,
                  height: slotBox.height,
                  border: 2,
                  borderStyle: 'dashed',
                  borderColor: slotBox.home ? 'divider' : 'primary.main',
                  borderRadius: 2,
                  bgcolor: (theme) =>
                    slotBox.home ? 'transparent' : `${theme.palette.primary.main}1A`,
                  pointerEvents: 'none',
                  // Below the card, which may cover part of it.
                  zIndex: (theme) => theme.zIndex.tooltip - 1,
                }}
              />
            )}
            {/* Let go here: the task goes back where it was. Where Undo shows, so it is found. */}
            <Box
              ref={cancelTarget}
              data-testid="drag-cancel"
              data-hot={cancelling || undefined}
              aria-hidden
              sx={{
                position: 'fixed',
                ...UNDO_SPOT,
                width: CANCEL_SIZE,
                height: CANCEL_SIZE,
                borderRadius: '50%',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                border: 1.5,
                borderColor: cancelling ? 'error.main' : 'divider',
                // Solid, so the card under it doesn't show through: a red tint over the paper.
                bgcolor: 'background.paper',
                backgroundImage: (theme) =>
                  cancelling
                    ? `linear-gradient(${theme.palette.error.main}2E, ${theme.palette.error.main}2E)`
                    : 'none',
                color: cancelling ? 'error.main' : 'text.secondary',
                boxShadow: 6,
                transform: cancelling ? 'scale(1.15)' : 'none',
                transition: 'transform 150ms ease-out, background-color 150ms, color 150ms',
                animation: 'drag-cancel-pop 160ms ease-out',
                '@keyframes drag-cancel-pop': { from: { transform: 'scale(0.6)', opacity: 0 } },
                pointerEvents: 'none',
                // Over the card, which the finger brings along onto it.
                zIndex: (theme) => theme.zIndex.tooltip + 1,
              }}
            >
              <CloseRounded sx={{ fontSize: 18 }} />
              <Box component="span" sx={{ fontSize: 9, lineHeight: 1.1, whiteSpace: 'nowrap' }}>
                {t('common.cancel')}
              </Box>
            </Box>
            {pointer && (
              // The card itself rides up and down with the finger, where it was grabbed.
              <Paper
                aria-hidden
                data-testid="drag-card"
                elevation={8}
                sx={{
                  position: 'fixed',
                  top: pointer.y - active.row.grab,
                  left: active.row.left,
                  width: active.row.width,
                  minHeight: active.row.height,
                  px: 2,
                  display: 'flex',
                  alignItems: 'center',
                  borderRadius: 2,
                  border: 1,
                  borderColor: cancelling ? 'divider' : 'primary.main',
                  opacity: 0.95,
                  pointerEvents: 'none',
                  zIndex: (theme) => theme.zIndex.tooltip,
                }}
              >
                <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
                  {active.title}
                </Typography>
              </Paper>
            )}
          </>,
          document.body,
        )}
    </DragContext.Provider>
  );
}
