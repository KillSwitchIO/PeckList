import type { GroupTarget } from '../../core/groupDrop.ts';
import { Box, Button } from '@mui/material';
import { startTransition, useEffect, useState } from 'react';
import { isTopLevel, subtaskTree } from '../../core/queries.ts';
import { t } from '../i18n/i18n.ts';
import type { Task, WorkspaceFile } from '../../core/types.ts';
import { getEntity } from '../../core/collections.ts';
import { useCollapsedSet, withoutCollapsed } from '../hooks/useCollapsedSet.ts';
import { useWorkspace } from '../store/hooks.ts';
import { occurrenceOf } from '../../core/occurrences.ts';
import { TaskRow } from './TaskRow.tsx';

interface TreeRow {
  task: Task;
  depth: number;
  hasChildren: boolean;
  /** Nearest shown ancestor; null for a root row */
  parentId: string | null;
}

/**
 * Whether `task` will show nested under an ancestor in this view: walking up, an ancestor that
 * is itself in the view takes it in; an ancestor with a place of its own elsewhere (say, another
 * date) breaks the chain, and the task stands on its own.
 */
function nestsUnderAncestor(
  workspace: WorkspaceFile,
  task: Task,
  inView: Set<string>,
  ownPlace: (task: Task) => boolean,
): boolean {
  // The top of a loop of parents stands on its own, with the rest of the loop under it.
  if (isTopLevel(workspace, task)) return false;
  let parentId = task.parentId;
  const seen = new Set<string>();
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    if (inView.has(parentId)) return true;
    const parent = getEntity(workspace, 'tasks', parentId);
    if (!parent || parent.deletedAt !== null || ownPlace(parent)) return false;
    parentId = parent.parentId;
  }
  return false;
}

/** Rows drawn at first, and how many more each "Show more" adds. */
export const ROW_PAGE = 200;
const MORE_ROWS = 500;

/** The shortest a row is (one line, compact), for how many fit on the screen. */
const SHORTEST_ROW = 40;

/**
 * How many rows a tree draws in the render that puts it on the page: as many as fit on the screen,
 * and a few more for a scroll that starts at once. The rest follow straight after (TaskTree).
 */
function firstScreenRows(height = typeof window === 'undefined' ? 0 : window.innerHeight) {
  return Math.ceil(height / SHORTEST_ROW) + 5;
}

/** Where rows dragged in a tree may go: a list's own order, or a group standing for a value. */
export type DragZone = { listId: string } | { group: GroupTarget | null };

function zoneAttributes(zone: DragZone): Record<string, string> {
  if ('listId' in zone) return { 'data-drag-zone': '', 'data-list': zone.listId };
  if (!zone.group) return { 'data-drag-zone': '', 'data-drop-kind': 'none' };
  return {
    'data-drag-zone': '',
    'data-drop-kind': zone.group.kind,
    'data-drop-value': zone.group.value,
    ...(zone.group.until ? { 'data-drop-until': zone.group.until } : {}),
  };
}

/**
 * Tasks with their open subtasks indented underneath. Parents get a chevron to hide or show
 * their subtasks (remembered in this browser).
 *
 * `tasks` are the view's own tasks (a list's top-level tasks, a day's tasks, a tag's tasks).
 * A subtask follows its parent unless `ownPlace` says it belongs somewhere else (a subtask with
 * its own date in date views): then it nests only when it is in this view too, and otherwise
 * appears in its own spot, where the row names its parent.
 */
export function TaskTree({
  tasks,
  showList = false,
  ownPlace = () => false,
  dragZone,
}: {
  tasks: Task[];
  showList?: boolean;
  ownPlace?: (task: Task) => boolean;
  /** Rows can be dragged here: a list's own order, or a group standing for a value (null: drag out only) */
  dragZone?: DragZone;
}) {
  const workspace = useWorkspace();
  const { collapsed, toggle } = useCollapsedSet('pecklist.collapsedTasks');
  const inView = new Set(tasks.map((task) => task.id));
  const follows = (task: Task) => inView.has(task.id) || !ownPlace(task);

  const rows: TreeRow[] = tasks
    .filter((task) => !nestsUnderAncestor(workspace, task, inView, ownPlace))
    .flatMap((root) => {
      // Drop subtasks that live elsewhere, with everything under them.
      const dropped = new Set<string>();
      const below = subtaskTree(workspace, root.id, { openOnly: true }).filter((node) => {
        if ((node.task.parentId && dropped.has(node.task.parentId)) || !follows(node.task)) {
          dropped.add(node.task.id);
          return false;
        }
        return true;
      });
      const hasKids = (id: string) => below.some((node) => node.task.parentId === id);
      return [
        { task: root, depth: 0, hasChildren: hasKids(root.id), parentId: null },
        ...below.map((node) => ({
          task: node.task,
          depth: node.depth + 1,
          hasChildren: hasKids(node.task.id),
          parentId: node.task.parentId,
        })),
      ];
    });
  const visible = withoutCollapsed(
    rows,
    (row) => row.task.id,
    (row) => row.parentId,
    collapsed,
  );
  // Thousands of rows take seconds to draw: the first ones now, more on asking.
  const [limit, setLimit] = useState(ROW_PAGE);
  // A long view comes on the page with the rows that fit on the screen, and the rest are drawn
  // straight after as a transition, which React draws in slices between the page's own work: the
  // rows a start shows came 0.4 s sooner with 171 on Today (4x CPU). Every row is then on the page,
  // as before, for the keyboard, drags and the browser's find. Held until the tree first has more
  // rows than fit: in the Android app a view can be on the page before its tasks are (they arrive
  // from the app's own storage), and they then came in whole.
  const [firstScreen] = useState(() => firstScreenRows());
  const [allDrawn, setAllDrawn] = useState(false);
  const overflows = visible.length > firstScreen;
  useEffect(() => {
    if (overflows && !allDrawn) startTransition(() => setAllDrawn(true));
  }, [overflows, allDrawn]);
  const shown = visible.slice(0, allDrawn ? limit : Math.min(limit, firstScreen));
  const hidden = visible.length - shown.length;

  return (
    <Box
      component="ul"
      sx={{ listStyle: 'none', m: 0, p: 0 }}
      {...(dragZone ? zoneAttributes(dragZone) : {})}
    >
      {shown.map((row) => (
        <li
          key={row.task.id}
          // A repeating task's date to come is no place to drop a task.
          {...(dragZone && !occurrenceOf(row.task)
            ? { 'data-drag-row': row.task.id, 'data-depth': row.depth }
            : {})}
        >
          <TaskRow
            task={row.task}
            depth={row.depth}
            draggable={dragZone !== undefined}
            // Every row names its list in views that mix lists (TickTick style); only roots name
            // their parent, nested rows sit under it already.
            showList={showList}
            showParent={row.depth === 0}
            {...(row.hasChildren
              ? {
                  expander: {
                    open: !collapsed.has(row.task.id),
                    onToggle: () => toggle(row.task.id),
                  },
                }
              : {})}
          />
        </li>
      ))}
      {/* Not for the rows still to come straight after: only those past the limit. */}
      {hidden > 0 && shown.length >= limit && (
        <li>
          <Button
            size="small"
            onClick={() => setLimit((current) => current + MORE_ROWS)}
            sx={{ my: 0.5, ml: 0.5, textTransform: 'none' }}
          >
            {t('tasks.showMore', { count: Math.min(hidden, MORE_ROWS) })}
          </Button>
        </li>
      )}
    </Box>
  );
}
