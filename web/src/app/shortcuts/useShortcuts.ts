import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { getEntity, isLive } from '../../core/collections.ts';
import { canEditTask } from '../../core/sharing.ts';
import { toggleTaskDone } from '../../core/tasks.ts';
import { deleteAsking } from '../repeat/repeatActions.ts';
import { typing } from '../hooks/keys.ts';
import { t } from '../i18n/i18n.ts';
import { useWorkspaceStore } from '../store/hooks.ts';
import { duplicate } from '../tasks/duplicateActions.ts';
import { focusAddTask } from '../tasks/focusAddTask.ts';
import { useTaskSelection } from '../tasks/selection.ts';
import { matchShortcut, type ShortcutAction } from './shortcuts.ts';
import { countUse } from '../telemetry/usage.ts';

/** How long G waits for its second key. */
const SEQUENCE_MS = 1200;
/** Keys that go on acting while held: next and previous row. */
const STEPS = new Set(['j', 'k', 'arrowdown', 'arrowup']);

/** Task rows on the page, in order (their open buttons carry `data-task-row`). */
const taskRows = () => [...document.querySelectorAll<HTMLElement>('main [data-task-row]')];

/**
 * The details drawer of a mid-size screen (AppShell). It is a modal, but it shows the task the row
 * shortcuts act on, so J, K, Space, Delete and the rest keep working while it is open (QA, Edge and
 * Firefox, 2026-11-21: below 1200 px they did nothing).
 */
const TASK_DRAWER = '[data-task-drawer]';

/** Whether a dialog, menu, popover or sheet is open, the details drawer aside (see keys.ts). */
const popupOpen = () =>
  document.querySelector(`.MuiModal-root:not(.MuiModal-hidden):not(${TASK_DRAWER})`) !== null;

/** Controls that Space or Delete belong to when focused. */
const CONTROL =
  'button, a[href], input, textarea, select, [contenteditable], [role="button"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="tab"], [role="option"], [role="radio"], [role="slider"], [role="combobox"], [role="link"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="spinbutton"], [role="textbox"], [role="searchbox"], [role="treeitem"], [role="gridcell"]';

/**
 * Whether Space and Delete act on the open task with this focused: nothing, a task row's own
 * button, or the details drawer itself (it takes focus when it opens), not a control inside it.
 */
function actsOnTask(focused: Element | null): boolean {
  if (!(focused instanceof HTMLElement) || focused === document.body) return true;
  if (focused.hasAttribute('data-task-row')) return true;
  return focused.closest(TASK_DRAWER) !== null && focused.closest(CONTROL) === null;
}

/**
 * The app's keyboard shortcuts (see shortcuts.ts). Returns whether the "?" list is open, and ways
 * to open (the profile menu) and close it.
 */
export function useShortcuts(): { helpOpen: boolean; openHelp: () => void; closeHelp: () => void } {
  const navigate = useNavigate();
  const store = useWorkspaceStore();
  const { selectedId, open, close } = useTaskSelection();
  const [helpOpen, setHelpOpen] = useState(false);
  const pending = useRef<{ key: string; at: number } | null>(null);
  // The latest selection for the listener (set in an effect, never during render).
  const selection = useRef({ selectedId, open, close });
  useEffect(() => {
    selection.current = { selectedId, open, close };
  }, [selectedId, open, close]);

  useEffect(() => {
    const run = (action: ShortcutAction): boolean => {
      const { selectedId: current, open: openTask, close: closeTask } = selection.current;
      const state = store.getState();
      const workspace = state.workspace;
      const task = current && workspace ? getEntity(workspace, 'tasks', current) : undefined;
      const editable =
        task !== undefined && isLive(task) && canEditTask(workspace!, state.context().userId, task);
      switch (action.kind) {
        case 'go':
          void navigate(action.path);
          return true;
        case 'search':
          void navigate('/search');
          return true;
        case 'help':
          setHelpOpen(true);
          return true;
        case 'addTask':
          if (!focusAddTask()) {
            void navigate('/inbox');
            setTimeout(focusAddTask, 0);
          }
          return true;
        case 'next':
        case 'previous': {
          const rows = taskRows();
          if (rows.length === 0) return false;
          const at = rows.findIndex((row) => row.dataset.taskRow === current);
          const index =
            at < 0
              ? action.kind === 'next'
                ? 0
                : rows.length - 1
              : Math.min(rows.length - 1, Math.max(0, at + (action.kind === 'next' ? 1 : -1)));
          const row = rows[index]!;
          openTask(row.dataset.taskRow!);
          row.focus();
          row.scrollIntoView?.({ block: 'nearest' });
          return true;
        }
        case 'edit': {
          if (!editable) return false;
          const title = document.querySelector<HTMLTextAreaElement>(
            `[aria-label="${t('task.details')}"] [data-task-title]`,
          );
          title?.focus();
          title?.select();
          return title !== null;
        }
        case 'complete':
          if (!editable) return false;
          state.apply(
            (ctx, ws) => toggleTaskDone(ctx, ws, task.id),
            task.status === 'open' ? t('undo.completed') : t('undo.reopened'),
          );
          return true;
        case 'duplicate':
          if (!editable) return false;
          duplicate(state.apply, workspace!, [task.id], openTask);
          return true;
        case 'delete':
          if (!editable) return false;
          void deleteAsking(state.apply, task).then((deleted) => {
            if (deleted) closeTask();
          });
          return true;
      }
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      if (typing() || popupOpen()) return;
      // A held key acts once, except stepping through rows, which is what holding J or K is for.
      if (event.repeat && !STEPS.has(event.key.toLowerCase())) {
        event.preventDefault();
        return;
      }
      const key = event.key.toLowerCase();
      // Space and Delete act on the open task, except where they belong to a focused control
      // (a button's Space presses it); a task row's own button is fine.
      if ((key === ' ' || key === 'delete') && !actsOnTask(document.activeElement)) return;
      const now = Date.now();
      const earlier =
        pending.current && now - pending.current.at < SEQUENCE_MS ? pending.current : null;
      const pressed = earlier ? [earlier.key, key] : [key];
      const found = matchShortcut(pressed);
      if (found === 'pending') {
        pending.current = { key, at: now };
        event.preventDefault();
        return;
      }
      pending.current = null;
      if (!found) return;
      if (run(found.action)) {
        event.preventDefault();
        countUse('shortcut');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, store]);

  return { helpOpen, openHelp: () => setHelpOpen(true), closeHelp: () => setHelpOpen(false) };
}
