import CheckCircleRounded from '@mui/icons-material/CheckCircleRounded';
import ChecklistRounded from '@mui/icons-material/ChecklistRounded';
import RadioButtonUncheckedRounded from '@mui/icons-material/RadioButtonUncheckedRounded';
import NotificationsNoneRounded from '@mui/icons-material/NotificationsNoneRounded';
import RepeatRounded from '@mui/icons-material/RepeatRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import LinkRounded from '@mui/icons-material/LinkRounded';
import SubdirectoryArrowRightRounded from '@mui/icons-material/SubdirectoryArrowRightRounded';
import { Box, ButtonBase, Checkbox, IconButton, Typography, useTheme } from '@mui/material';
import { useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { blockersOf, waitingOn, warns } from '../../core/blocking.ts';
import { getEntity } from '../../core/collections.ts';
import { localTimeZone } from '../../core/dates.ts';
import { subtaskProgress } from '../../core/queries.ts';
import { assigneesOf, describePrincipal } from '../../core/sharing.ts';
import { tagsOfTask } from '../../core/tags.ts';
import { isPinned, setPinned, setTaskStatus, toggleTaskDone } from '../../core/tasks.ts';
import type { Priority, Task, WorkspaceFile } from '../../core/types.ts';
import { waitingText } from './blockingText.ts';
import { ownEvent } from '../hooks/ownEvent.ts';
import { useLongPress } from '../hooks/useLongPress.ts';
import { t } from '../i18n/i18n.ts';
import { AvatarStack } from '../friends/AvatarStack.tsx';
import { listName } from '../lists/listName.ts';
import { useApply, useWorkspace } from '../store/hooks.ts';
import { TaskReadOnly, useCanEditTask, useReadOnly } from './readOnly.ts';
import { useTaskDrag } from './drag/dragContext.ts';
import { useCompactRows, useTwoLineRows } from '../layout/rowLayout.ts';
import { keyboardMove } from '../../core/taskDrag.ts';
import { TagChips } from '../tags/TagChip.tsx';
import { useTaskSelection } from './selection.ts';
import { useBulkSelect, useInSection } from './bulkSelect.ts';
import { birdColors } from './birdColors.ts';
import { bumpClosedCount, playCheckOff } from './checkOff.ts';
import { CHECK_PATH, CROSS_PATH } from './closedMarks.ts';
import { DateButton, TaskDateSheet } from './DateButton.tsx';
import { SwipeRow } from './SwipeRow.tsx';
import { useRowDate } from './rowDate.ts';
import { MoveToListDialog, TaskMenu, type TaskMenuAnchor } from './TaskMenu.tsx';
import { useOpenedOnce } from '../hooks/useOpenedOnce.ts';
import { useRowsMark } from './rowsMark.ts';
import { isBlankDraft } from './drafts.ts';
import { openedFromRow } from './detailFocus.ts';
import { occurrenceOf } from '../../core/occurrences.ts';
import { OccurrenceRow } from '../repeat/OccurrenceRow.tsx';
import { deleteAsking } from '../repeat/repeatActions.ts';

const PRIORITY_KEY = { 0: 'none', 1: 'low', 2: 'medium', 3: 'high' } as const satisfies Record<
  Priority,
  string
>;

/**
 * Rounded-square checkbox; its border carries the priority color. Held (a finger), it opens the
 * task's menu (spec: R-FB-69): the row itself only drags.
 */
export function PriorityCheckbox({
  task,
  hold,
}: {
  task: Task;
  /** The long press that opens the task's menu */
  hold?: ReturnType<typeof useLongPress>;
}) {
  const theme = useTheme();
  const apply = useApply();
  const readOnly = useReadOnly();
  const { pathname } = useLocation();
  // The bird is still flying: the task is not written as done yet, and another tap waits.
  const flying = useRef(false);
  const ring = theme.pecklist.priority[PRIORITY_KEY[task.priority]].fill;
  const done = task.status !== 'open';
  const title = task.title || t('task.untitled');
  return (
    <IconButton
      size="small"
      role="checkbox"
      aria-checked={done}
      aria-label={done ? t('task.reopen', { title }) : t('task.complete', { title })}
      {...(task.status === 'wontdo' ? { title: t('task.markedWontDo') } : {})}
      {...(hold ?? {})}
      data-row-checkbox=""
      disabled={readOnly}
      onClick={(event) => {
        event.stopPropagation();
        if (done) {
          apply((ctx, ws) => toggleTaskDone(ctx, ws, task.id), t('undo.reopened'));
          return;
        }
        if (flying.current) return;
        // Written once the bird is done, and only if nothing closed it meanwhile.
        const complete = () =>
          apply(
            (ctx, ws) =>
              getEntity(ws, 'tasks', task.id)?.status === 'open'
                ? setTaskStatus(ctx, ws, task.id, 'done')
                : ws,
            t('undo.completed'),
          );
        // Delivery on Today, to the Closed count; a swoop along the row everywhere else.
        const style = pathname === '/today' ? 'deliver' : 'swoop';
        const playing = playCheckOff(event.currentTarget, style, birdColors(theme));
        if (!playing) {
          complete();
          return;
        }
        flying.current = true;
        void playing.then(() => {
          flying.current = false;
          complete();
          if (style === 'deliver') requestAnimationFrame(bumpClosedCount);
        });
      }}
      sx={{ p: 0.75 }}
    >
      <Box
        sx={{
          width: 16,
          height: 16,
          borderRadius: '4px',
          border: `1.5px solid ${done ? theme.palette.text.disabled : ring}`,
          bgcolor: done ? theme.palette.text.disabled : 'transparent',
          display: 'grid',
          placeItems: 'center',
          color: theme.palette.background.paper,
        }}
      >
        {done && (
          <Box component="svg" viewBox="0 0 24 24" aria-hidden sx={{ width: 14, height: 14 }}>
            <path
              d={task.status === 'done' ? CHECK_PATH : CROSS_PATH}
              fill="none"
              stroke="currentColor"
              strokeWidth={3}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Box>
        )}
      </Box>
    </IconButton>
  );
}

/** Fixed date column, right-aligned: dates sit flush right and list names line up in every view. */
const DATE_COLUMN = '10rem';

/** Indent per subtask level in list trees. */
const INDENT = 24;

export interface RowExpander {
  open: boolean;
  onToggle: () => void;
}

/** Picking rows for a bulk change: the row toggles instead of opening. */
export interface RowSelection {
  selected: boolean;
  onToggle: () => void;
}

type TaskRowProps = Parameters<typeof TaskRowContent>[0];

/** Whether a task has a blocked-by link to show (a live task, or one this device can't see). */
function hasLinks(workspace: WorkspaceFile, task: Task): boolean {
  const { shown, hidden } = blockersOf(workspace, task);
  return shown.length > 0 || hidden.length > 0;
}

/**
 * One task in a list. A blank task the add bar's expand button made for its form stays out of the
 * lists until it has a title (R-FB-93): closed still empty, it goes again.
 */
export function TaskRow(props: TaskRowProps) {
  if (isBlankDraft(props.task)) return null;
  // A repeating task's date to come (core/occurrences) is not a task of its own.
  const occurrence = occurrenceOf(props.task);
  if (occurrence) return <OccurrenceRow task={props.task} occurrence={occurrence} />;
  return <TaskRowContent {...props} />;
}

function TaskRowContent({
  task,
  showList = false,
  showParent = true,
  depth = 0,
  expander,
  draggable = false,
  dueFirst = false,
  select: ownSelect,
  onHold,
}: {
  task: Task;
  /** Show the task's list (views that mix lists) */
  showList?: boolean;
  /** Name the parent of a subtask (off for rows nested under that parent) */
  showParent?: boolean;
  /** Subtask level in a list tree (indents the row) */
  depth?: number;
  /** Chevron to show or hide this task's subtasks */
  expander?: RowExpander;
  /** In a list that can be reordered: drag it, or Alt+arrows from the keyboard */
  draggable?: boolean;
  /** Show (and edit) the due date on the right even when the task has a start (Due dates view) */
  dueFirst?: boolean;
  /** Selecting rows: a checkbox replaces the priority one, and the row toggles */
  select?: RowSelection;
  /** A touch hold does this instead of opening the menu (starting a selection) */
  onHold?: () => void;
}) {
  useRowsMark();
  const workspace = useWorkspace();
  const { selectedId, open } = useTaskSelection();
  // Picking many (the view menu's Select): the page's own picking, if it has one, comes first.
  const bulk = useBulkSelect();
  useInSection(task.id, bulk?.selecting ?? false);
  const select: RowSelection | undefined =
    ownSelect ??
    (bulk?.selecting
      ? {
          selected: bulk.picked.has(task.id),
          onToggle: () => bulk.toggle([task.id], !bulk.picked.has(task.id)),
        }
      : undefined);
  const list = getEntity(workspace, 'lists', task.listId);
  const parent = task.parentId ? getEntity(workspace, 'tasks', task.parentId) : undefined;
  const progress = subtaskProgress(workspace, task.id);
  const tags = tagsOfTask(workspace, task);
  const assigned = assigneesOf(task).map((principal) => describePrincipal(workspace, principal));
  // Blocked-by links (PL-055): the chain mark while a task it waits on is open, warning-coloured
  // when it starts before one of them ends. Linked at all keeps a phone row's second line, so the
  // row keeps its height as the last blocker is completed.
  const linked = Object.keys(task.blockedBy).length > 0 && hasLinks(workspace, task);
  const waiting = linked ? waitingOn(workspace, task) : [];
  const late = waiting.filter((blocker) => warns(task, blocker, localTimeZone()));
  // Two lines on phones and in narrow list columns (beside the details panel), unless the view's
  // rows are compact: then one line everywhere, and a narrow one keeps only the title, the small
  // marks and the date.
  const narrow = useTwoLineRows();
  const compact = useCompactRows();
  const twoLine = narrow && !compact;
  const slim = compact && narrow;
  const { text: dateText } = useRowDate(task, dueFirst);
  const done = task.status !== 'open';
  const title = task.title || t('task.untitled');
  const selected = selectedId === task.id;
  const [menu, setMenu] = useState<TaskMenuAnchor | null>(null);
  // A left swipe's Date and Move.
  const [swipeDate, setSwipeDate] = useState<HTMLElement | null>(null);
  const menuUsed = useOpenedOnce(menu !== null);
  const swipeDateUsed = useOpenedOnce(swipeDate !== null);
  const [moving, setMoving] = useState(false);
  // A hold on the row starts picking where the page picks (Due dates); the menu is the checkbox's.
  const longPress = useLongPress(() => onHold?.());
  // Not from a hold on the checkbox: that one is the menu's.
  const rowHold = {
    ...longPress,
    onPointerDown: (event: React.PointerEvent) => {
      if ((event.target as Element).closest('[data-row-checkbox]')) return;
      longPress.onPointerDown(event);
    },
  };
  const checkboxHold = useLongPress((position) => {
    // Until the finger lifts (and a moment after), closing is the lift's click, not a choice.
    // Android may end the held touch with a cancel instead (its own long press, or the finger
    // moving on): no click follows that, and the menu must close on the next tap or Back.
    heldOpen.current = Infinity;
    const lifted = () => {
      heldOpen.current = performance.now();
      window.removeEventListener('pointerup', lifted, true);
      window.removeEventListener('pointercancel', lifted, true);
    };
    window.addEventListener('pointerup', lifted, true);
    window.addEventListener('pointercancel', lifted, true);
    setMenu({ position });
  });
  // A menu a hold opened ignores the click that lifting the finger sends onto its backdrop.
  const heldOpen = useRef(0);
  const closeMenu = () => {
    if (performance.now() - heldOpen.current < 400) return;
    setMenu(null);
  };
  // What last pressed the row: a finger's long press is not a right click.
  const pointerKind = useRef('mouse');
  const canEdit = useCanEditTask(task);
  const apply = useApply();
  const drag = useTaskDrag();
  const dragging = draggable && canEdit && drag !== null;
  const gesture = dragging ? drag.gesture(task, depth) : null;
  const dimmed = drag?.dimmed.has(task.id) ?? false;
  // Keyboard moves: Alt+Up/Down among its siblings, Alt+Right/Left to nest and outdent.
  const keyMove = (key: string): boolean => {
    const move = keyboardMove(key);
    if (!move) return false;
    apply((ctx, ws) => move(ctx, ws, task.id), t('undo.moved'));
    return true;
  };

  // Who, how far along, whose subtask, which list: beside the title, or under it on phones.
  const details = (
    <>
      {task.status === 'open' && task.recurrence && (
        <Box
          component="span"
          role="img"
          aria-label={t('repeat.has')}
          title={t('repeat.has')}
          sx={{ display: 'inline-flex', color: 'text.secondary' }}
        >
          <RepeatRounded sx={{ fontSize: 15 }} />
        </Box>
      )}
      {waiting.length > 0 && (
        <Box
          component="span"
          role="img"
          aria-label={waitingText(waiting, late)}
          title={waitingText(waiting, late)}
          data-testid="waiting-mark"
          sx={{
            display: 'inline-flex',
            color: late.length > 0 ? 'warning.main' : 'text.secondary',
          }}
        >
          <LinkRounded sx={{ fontSize: 15, transform: 'rotate(-45deg)' }} />
        </Box>
      )}
      {task.status === 'open' && (task.reminders?.length ?? 0) > 0 && (
        <Box
          component="span"
          role="img"
          aria-label={t('reminder.has')}
          title={t('reminder.has')}
          sx={{ display: 'inline-flex', color: 'text.secondary' }}
        >
          <NotificationsNoneRounded sx={{ fontSize: 15 }} />
        </Box>
      )}
      {assigned.length > 0 && (
        <Box
          component="span"
          role="img"
          aria-label={t('assignee.row', {
            names: assigned.map((each) => each.name).join(', '),
          })}
          title={t('assignee.row', { names: assigned.map((each) => each.name).join(', ') })}
          sx={{ display: 'inline-flex' }}
        >
          <AvatarStack people={assigned} size={18} max={2} />
        </Box>
      )}
      {progress.total > 0 && (
        <Box
          component="span"
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.25,
            color: 'text.secondary',
          }}
        >
          <ChecklistRounded sx={{ fontSize: 16 }} />
          {t('task.subtasks', { done: progress.done, total: progress.total })}
        </Box>
      )}
      {/* A subtask shown away from its parent names it (not on a narrow compact row: no room). */}
      {showParent && parent && !slim && (
        <Box
          component="span"
          title={t('task.subtaskOf', { title: parent.title || t('task.untitled') })}
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.25,
            maxWidth: '12rem',
            color: 'text.secondary',
          }}
        >
          <SubdirectoryArrowRightRounded sx={{ fontSize: 16 }} />
          <Box
            component="span"
            sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {parent.title || t('task.untitled')}
          </Box>
        </Box>
      )}
    </>
  );
  const showsList = showList && list && !list.isInbox;
  const hasDetails =
    dateText !== null ||
    task.progress > 0 ||
    tags.length > 0 ||
    assigned.length > 0 ||
    progress.total > 0 ||
    (showParent && parent !== undefined) ||
    showsList ||
    linked;
  const openButton = {
    onClick: (event: React.MouseEvent) => {
      if (select) {
        select.onToggle();
        return;
      }
      // Enter or Space: the details title takes the keyboard (detailFocus.ts).
      openedFromRow(task.id, event.detail === 0);
      open(task.id);
    },
    ...(dragging
      ? {
          onKeyDown: (event: React.KeyboardEvent) => {
            if (!event.altKey || event.ctrlKey || event.metaKey) return;
            if (keyMove(event.key)) event.preventDefault();
          },
        }
      : {}),
    'aria-label': t('task.open', { title }),
    // J / K (keyboard shortcuts) step through the rows that carry this.
    'data-task-row': task.id,
    // No ripple: it spread over the row after the details had opened and read as lag.
    disableRipple: true,
  };
  const checkbox = select ? (
    // Picking is a circle, so it never reads as completing.
    <Checkbox
      size="small"
      checked={select.selected}
      onChange={select.onToggle}
      onClick={(event) => event.stopPropagation()}
      icon={<RadioButtonUncheckedRounded />}
      checkedIcon={<CheckCircleRounded />}
      slotProps={{ input: { 'aria-label': t('task.select', { title }) } }}
      sx={{ p: 0.75 }}
    />
  ) : (
    <PriorityCheckbox task={task} hold={checkboxHold} />
  );
  const titleText = (
    <Typography
      // Typewriter mode types it out (R-FB-122).
      data-row-title=""
      noWrap={!twoLine}
      sx={{
        color: done ? 'text.disabled' : 'text.primary',
        // Won't do reads as dropped, not finished.
        textDecoration: task.status === 'wontdo' ? 'line-through' : 'none',
        ...(compact ? { fontSize: '0.875rem' } : {}),
        // Phones give the title the whole width and up to two lines.
        ...(twoLine
          ? {
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              overflowWrap: 'anywhere',
            }
          : {}),
      }}
    >
      {title}
    </Typography>
  );

  return (
    <TaskReadOnly value={!canEdit}>
      <SwipeRow
        // Not while its menu or date picker is open: dragging the progress slider is not a swipe.
        enabled={canEdit && !select && !menu && !swipeDate}
        holdDrags={gesture !== null}
        done={done}
        pinned={isPinned(task)}
        run={(action, anchor) => {
          if (action === 'complete') {
            apply(
              (ctx, ws) => setTaskStatus(ctx, ws, task.id, done ? 'open' : 'done'),
              done ? t('undo.reopened') : t('undo.completed'),
            );
          } else if (action === 'date') {
            setSwipeDate(anchor);
          } else if (action === 'move') {
            setMoving(true);
          } else if (action === 'pin') {
            apply(
              (ctx, ws) => setPinned(ctx, ws, task.id, !isPinned(task)),
              isPinned(task) ? t('undo.unpinned') : t('undo.pinned'),
            );
          } else if (action === 'wontDo') {
            apply((ctx, ws) => setTaskStatus(ctx, ws, task.id, 'wontdo'), t('undo.wontDo'));
          } else {
            void deleteAsking(apply, task);
          }
        }}
      >
        <Box
          // A right click opens the menu. A phone sends this on any long press too: there it is
          // the drag's (or the checkbox's) to handle, so no menu from the row.
          onPointerDownCapture={(event) => {
            pointerKind.current = event.pointerType;
          }}
          onContextMenu={(event) => {
            // A right click in a popup the row opened (its date picker) is the popup's.
            if (!ownEvent(event)) return;
            event.preventDefault();
            // A finger's long press is not a right click. Chrome says which it was on the event
            // itself, and must be asked: it may send a long press's menu to the row next to the
            // finger (it nudges a long press toward something to press), which saw no press.
            const kind =
              (event.nativeEvent as Partial<PointerEvent>).pointerType || pointerKind.current;
            if (kind === 'touch' || kind === 'pen') return;
            setMenu({ position: { top: event.clientY, left: event.clientX } });
          }}
          // A hold anywhere on the row but its checkbox: the drag where rows drag, else picking
          // where the page picks (Due dates). On the whole row, not the title button alone: a
          // phone's row is mostly its details line, date and padding (0.17.0 dragged from the
          // title only).
          {...(gesture ?? (onHold ? rowHold : {}))}
          data-compact={compact ? '' : undefined}
          sx={{
            position: 'relative',
            display: 'flex',
            alignItems: twoLine ? 'flex-start' : 'center',
            minHeight: compact ? 32 : 40,
            pl: `${4 + depth * INDENT}px`,
            opacity: dimmed ? 0.4 : 1,
            // A held finger drags: no text selection or callout taking the hold over.
            ...(dragging
              ? { userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }
              : {}),
            borderBottom: 1,
            borderColor: 'divider',
            bgcolor: selected || select?.selected ? 'action.selected' : 'transparent',
            '&:hover': { bgcolor: selected ? 'action.selected' : 'action.hover' },
            // List color as a thin stripe on the left edge (the Mess Drawer has no color).
            '&::before': {
              content: '""',
              position: 'absolute',
              left: 0,
              top: 4,
              bottom: 4,
              width: 3,
              borderRadius: 2,
              bgcolor: list && !list.isInbox ? list.color : 'transparent',
            },
          }}
        >
          {expander && (
            // Sits just left of the checkbox: in the page gutter for top-level tasks.
            <IconButton
              size="small"
              aria-expanded={expander.open}
              aria-label={
                expander.open
                  ? t('task.hideSubtasks', { title })
                  : t('task.showSubtasks', { title })
              }
              onClick={expander.onToggle}
              sx={{
                position: 'absolute',
                // Phones' gutter is narrower: a little further in, so none of it is off screen.
                left: depth * INDENT - (twoLine ? 16 : 20),
                ...(twoLine ? { top: 8 } : { top: '50%', transform: 'translateY(-50%)' }),
                p: 0.25,
                color: 'text.secondary',
              }}
            >
              <ChevronRightRounded
                sx={{
                  fontSize: 18,
                  transform: expander.open ? 'rotate(90deg)' : 'none',
                  transition: 'transform 120ms',
                }}
              />
            </IconButton>
          )}
          {twoLine ? (
            <>
              <Box sx={{ pt: 0.5 }}>{checkbox}</Box>
              <Box sx={{ flexGrow: 1, minWidth: 0, py: 1, pr: 1.5 }}>
                <ButtonBase
                  {...openButton}
                  sx={{ display: 'block', width: '100%', textAlign: 'left' }}
                >
                  {titleText}
                </ButtonBase>
                {/* Phones have no room beside the title: the rest goes on a line under it. */}
                {hasDetails && (
                  <Box
                    data-testid="task-meta"
                    // Tapping the details opens the task too (the title button is the one to focus),
                    // but not a tap in the date picker opened from them (0.14.0: it opened the task
                    // and the date was not set).
                    onClick={(event) => {
                      if (!ownEvent(event)) return;
                      if (select) select.onToggle();
                      else open(task.id);
                    }}
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      columnGap: 1.25,
                      rowGap: 0.25,
                      mt: 0.25,
                      typography: 'body2',
                      fontSize: '0.8125rem',
                      color: 'text.secondary',
                      // A link alone keeps a line's height when its mark goes (the last blocker done).
                      ...(linked ? { minHeight: '1.43em' } : {}),
                    }}
                  >
                    {showsList && <Box component="span">{listName(list, workspace)}</Box>}
                    <TagChips tags={tags} max={3} wrap={false} />
                    {details}
                    {/* The date keeps to the right, as on the wide row. */}
                    <Box sx={{ ml: 'auto', display: 'flex' }}>
                      <DateButton task={task} width="auto" compact dueFirst={dueFirst} />
                    </Box>
                  </Box>
                )}
              </Box>
            </>
          ) : (
            <>
              {checkbox}
              <ButtonBase
                {...openButton}
                sx={{
                  flexGrow: 1,
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: compact ? 1 : 1.5,
                  py: compact ? 0.25 : 1,
                  pr: slim ? 0.5 : 1.5,
                  textAlign: 'left',
                }}
              >
                <Box sx={{ flexGrow: 1, minWidth: 0 }}>{titleText}</Box>
                <Box
                  data-testid="task-meta"
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 1.25,
                    flexShrink: 0,
                    typography: 'body2',
                  }}
                >
                  {!slim && <TagChips tags={tags} max={2} wrap={false} />}
                  {details}
                  {/* The Mess Drawer is "no list", so its tasks show none. */}
                  {showsList && !slim && (
                    <Box component="span" sx={{ color: 'text.secondary' }}>
                      {listName(list, workspace)}
                    </Box>
                  )}
                </Box>
              </ButtonBase>
              {slim ? (
                // The short date, at the size it has under the title on a two-line row, off the edge.
                <Box
                  sx={{
                    display: 'flex',
                    alignSelf: 'stretch',
                    flexShrink: 0,
                    pr: 1.5,
                    fontSize: '0.8125rem',
                  }}
                >
                  <DateButton task={task} width="auto" compact dueFirst={dueFirst} />
                </Box>
              ) : (
                <DateButton task={task} width={DATE_COLUMN} dueFirst={dueFirst} />
              )}
            </>
          )}
          {menuUsed && <TaskMenu task={task} anchor={menu} onClose={closeMenu} showOpen />}
        </Box>
      </SwipeRow>
      {swipeDateUsed && (
        <TaskDateSheet
          task={task}
          anchor={swipeDate}
          onClose={() => setSwipeDate(null)}
          dueFirst={dueFirst}
        />
      )}
      {moving && <MoveToListDialog task={task} onClose={() => setMoving(false)} />}
    </TaskReadOnly>
  );
}

export function TaskRows({ tasks, showList }: { tasks: Task[]; showList?: boolean }) {
  return (
    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
      {tasks.map((task) => (
        <li key={task.id}>
          <TaskRow task={task} {...(showList === undefined ? {} : { showList })} />
        </li>
      ))}
    </Box>
  );
}
