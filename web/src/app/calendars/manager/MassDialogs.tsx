import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';
import type {
  CalendarManagerApi,
  CalendarReview,
  CleanupCount,
  MassAction,
  MassActionName,
  MassPreview,
  MassResult,
  ReviewEvent,
  ReviewTask,
} from '../../../ports/calendarManager.ts';
import type { CalendarLinkInfo, CalendarResult, CalendarsApi } from '../../../ports/calendars.ts';
import { t, type MessageKey } from '../../i18n/i18n.ts';
import { BottomSheet } from '../../layout/BottomSheet.tsx';
import { ProblemAlert } from '../../layout/ProblemAlert.tsx';
import { problemText } from '../calendarText.ts';
import type { FilterOption } from './ManagerFilters.tsx';
import { managerProblemText, reasonText, rowDate } from './managerText.ts';

/** A dialog on desktop, a sheet from the bottom on a phone (plan: mass action dialogs as sheets). */
function Shell({
  open,
  phone,
  title,
  onClose,
  actions,
  children,
}: {
  open: boolean;
  phone: boolean;
  title: string;
  onClose: () => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  if (phone)
    return (
      <BottomSheet open={open} onClose={onClose} label={title}>
        <Box sx={{ px: 2, pb: 2 }}>
          <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 500, mb: 1 }}>
            {title}
          </Typography>
          {children}
          <Stack spacing={1} sx={{ mt: 2 }}>
            {actions}
          </Stack>
        </Box>
      </BottomSheet>
    );
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>{children}</DialogContent>
      <DialogActions>{actions}</DialogActions>
    </Dialog>
  );
}

/** A refusal of a manager route, in words. */
function refusalText(code: string): string {
  if (code === 'too_many' || code === 'invalid_selection' || code === 'invalid_link')
    return t(`calendars.manager.problem.${code}` as MessageKey);
  if (code.startsWith('calendar_') && code !== 'calendar_not_found') return problemText(code);
  if (code === 'unknown_list' || code === 'unknown_tag') return problemText(code);
  return managerProblemText(code);
}

/** The preview's lines, as the mockup's Retag dialog lists them. */
function PreviewLines({ action, preview }: { action: MassActionName; preview: MassPreview }) {
  const lines: { text: string; danger?: boolean }[] = [];
  if (preview.changes === 0) lines.push({ text: t('calendars.manager.mass.nothing') });
  else
    lines.push({
      text:
        action === 'hide'
          ? t('calendars.manager.mass.changesEvents', { count: preview.changes })
          : t('calendars.manager.mass.changes', { count: preview.changes }),
    });
  for (const effect of preview.calendars) {
    if (effect.deletes > 0)
      lines.push({
        text: t('calendars.manager.mass.deletes', {
          count: effect.deletes,
          calendar: effect.calendar || t('calendars.untitled'),
        }),
        danger: true,
      });
    if (effect.creates > 0)
      lines.push({
        text: t('calendars.manager.mass.creates', {
          count: effect.creates,
          calendar: effect.calendar || t('calendars.untitled'),
        }),
      });
  }
  if (preview.skipped > 0)
    lines.push({ text: t('calendars.manager.mass.skipped', { count: preview.skipped }) });
  return (
    <Box
      role="status"
      sx={{ bgcolor: 'action.hover', borderRadius: 1, px: 1.5, py: 1, typography: 'body2' }}
    >
      {lines.map((line, index) => (
        <Box key={index} sx={{ color: line.danger ? 'error.main' : 'text.primary' }}>
          {line.text}
        </Box>
      ))}
      {preview.tagUnsynced && (
        <Box sx={{ color: 'warning.main', mt: 0.5 }}>{t('calendars.manager.mass.tagUnsynced')}</Box>
      )}
    </Box>
  );
}

/**
 * A mass action's confirm (spec: Mass actions): what it asks for (a tag, a list, a calendar), the
 * server's preview of what it would do, then the action with the preview's delete count, so a run
 * that would now delete more is refused and shown again with the new numbers.
 */
export function MassActionDialog({
  api,
  request,
  count,
  phone,
  tags,
  lists,
  calendars,
  onClose,
  onDone,
}: {
  api: CalendarManagerApi;
  /** The action and its rows; null when closed. */
  request: MassAction | null;
  /** How many rows were chosen, for the title. */
  count: number;
  phone: boolean;
  tags: readonly FilterOption[];
  lists: readonly FilterOption[];
  /** Synced calendars, for Add. */
  calendars: readonly FilterOption[];
  onClose: () => void;
  onDone: (result: MassResult) => void;
}) {
  const action = request?.action ?? 'leave_out';
  const [tagId, setTagId] = useState(request?.tagId ?? '');
  const [listId, setListId] = useState(request?.listId ?? '');
  const [linkId, setLinkId] = useState(request?.linkId ?? calendars[0]?.id ?? '');
  const [loaded, setLoaded] = useState<{ key: string; preview: MassPreview | null } | null>(null);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const ready =
    request !== null &&
    (action !== 'retag' || tagId !== '') &&
    (action !== 'move' || listId !== '') &&
    (action !== 'add' || (linkId !== '' && listId !== ''));
  const full: MassAction | null = ready
    ? {
        ...request,
        ...(action === 'retag' ? { tagId } : {}),
        ...(action === 'move' ? { listId } : {}),
        ...(action === 'add' ? { linkId, listId } : {}),
      }
    : null;
  const key = full ? JSON.stringify(full) : '';
  const preview = loaded?.key === key ? loaded.preview : undefined;

  useEffect(() => {
    if (!full) return;
    let live = true;
    api.preview(full).then(
      (answer) => {
        if (!live) return;
        setLoaded({ key, preview: answer.ok ? answer.value : null });
        if (!answer.ok) setProblem(refusalText(answer.code));
      },
      () => {
        if (live) setLoaded({ key, preview: null });
      },
    );
    return () => {
      live = false;
    };
    // `key` names everything the preview is read for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key]);

  const confirm = async () => {
    if (!full || !preview) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await api.run({ ...full, expectedDeletes: preview.deleteCount });
      if (answer.ok) {
        onDone(answer.value);
        return;
      }
      if (answer.code === 'changed_since_preview' && answer.preview) {
        setLoaded({ key, preview: answer.preview });
        setChanged(true);
        return;
      }
      setProblem(refusalText(answer.code));
    } catch {
      setProblem(t('calendars.problem.offline'));
    } finally {
      setBusy(false);
    }
  };

  const title =
    action === 'add'
      ? t('calendars.manager.mass.title.add')
      : t(`calendars.manager.mass.title.${action}` as MessageKey, { count });
  const danger = action === 'delete' || (preview?.deleteCount ?? 0) > 0;
  const verb =
    action === 'remove'
      ? t('calendars.manager.mass.removeShort')
      : t(`calendars.manager.mass.${action}` as MessageKey);
  const select = (
    label: string,
    value: string,
    set: (value: string) => void,
    options: readonly FilterOption[],
  ) => (
    <TextField
      select
      size="small"
      fullWidth
      label={label}
      value={value}
      onChange={(change) => {
        setChanged(false);
        setProblem(null);
        set(change.target.value);
      }}
    >
      {options.map((option) => (
        <MenuItem key={option.id} value={option.id}>
          {option.name}
        </MenuItem>
      ))}
    </TextField>
  );
  return (
    <Shell
      open={request !== null}
      phone={phone}
      title={title}
      onClose={busy ? () => undefined : onClose}
      actions={
        <>
          <Button onClick={onClose} disabled={busy} fullWidth={phone}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={danger ? 'outlined' : 'contained'}
            color={danger ? 'error' : 'primary'}
            disableElevation
            fullWidth={phone}
            disabled={!preview || preview.changes === 0 || busy}
            onClick={() => void confirm()}
          >
            {verb}
          </Button>
        </>
      }
    >
      <Stack spacing={1.5}>
        <Typography variant="body2" color="text.secondary">
          {t(`calendars.manager.mass.text.${action}` as MessageKey)}
        </Typography>
        {action === 'add' &&
          select(t('calendars.manager.mass.field.calendar'), linkId, setLinkId, calendars)}
        {action === 'retag' && select(t('calendars.manager.mass.field.tag'), tagId, setTagId, tags)}
        {(action === 'move' || action === 'add') &&
          select(t('calendars.manager.mass.field.list'), listId, setListId, lists)}
        {changed && (
          <Alert severity="warning" variant="outlined">
            {t('calendars.manager.mass.changedSince')}
          </Alert>
        )}
        {full &&
          (preview === undefined ? (
            <Typography
              variant="body2"
              color="text.secondary"
              role="status"
              sx={{ minHeight: '1.43em' }}
            >
              {t('calendars.manager.mass.counting')}
            </Typography>
          ) : preview === null ? (
            <Typography variant="body2" color="error">
              {t('calendars.manager.mass.failed')}
            </Typography>
          ) : (
            <PreviewLines action={action} preview={preview} />
          ))}
        <ProblemAlert problem={problem} />
      </Stack>
    </Shell>
  );
}

/** One tickable line of the review. */
function Tick({
  checked,
  onChange,
  title,
  second,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  title: string;
  second: string;
}) {
  return (
    <FormControlLabel
      sx={{ display: 'flex', mx: 0, py: 0.25, borderTop: 1, borderColor: 'divider' }}
      control={
        <Checkbox
          size="small"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
      }
      label={
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2" color={checked ? 'text.primary' : 'text.secondary'}>
            {title}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {second}
          </Typography>
        </Box>
      }
    />
  );
}

/**
 * The review before syncing (spec: Review before syncing, phone mockup): counts, then the tasks it
 * puts on the calendar and the events it imports, each ticked; an unticked task is left out and an
 * unticked event is skipped. Skipped events, with why, fold out. Saving sends the use with the
 * choices. If the calendar can't be read, the review says so and syncing can still start.
 */
export function ReviewDialog({
  calendars,
  api,
  link,
  tagId,
  tagName,
  listId,
  saveLabel,
  today,
  phone,
  onClose,
  onSaved,
}: {
  calendars: CalendarsApi;
  api: CalendarManagerApi;
  /** The calendar to sync; null when closed. */
  link: CalendarLinkInfo | null;
  tagId: string;
  tagName: string;
  listId?: string | undefined;
  /** "Start syncing" from the Sync with a tag flow, "Save" from the manager. */
  saveLabel: string;
  today: string;
  phone: boolean;
  onClose: () => void;
  onSaved: (link: CalendarLinkInfo) => void;
}) {
  const [review, setReview] = useState<CalendarReview | null | undefined>(undefined);
  const [readProblem, setReadProblem] = useState<string | null>(null);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [showSkipped, setShowSkipped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const linkId = link?.id ?? null;
  useEffect(() => {
    if (!linkId) return;
    let live = true;
    api.review(linkId, tagId, listId).then(
      (answer) => {
        if (!live) return;
        setReview(answer.ok ? answer.value : null);
        // Rate limited: say so; anything else reads as "couldn't be read", and syncing can still start.
        if (!answer.ok && answer.code === 'too_many')
          setReadProblem(t('calendars.problem.tooMany'));
      },
      () => {
        if (live) setReview(null);
      },
    );
    return () => {
      live = false;
    };
  }, [api, linkId, tagId, listId]);

  const toggle = (set: ReadonlySet<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.delete(id);
    else next.add(id);
    return next;
  };
  const save = async () => {
    if (!link) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer: CalendarResult<CalendarLinkInfo> = await calendars.setMode(link.id, {
        mode: 'sync',
        tagId,
        ...(listId ? { listId } : {}),
        ...(leftOut.size > 0 ? { leaveOut: [...leftOut] } : {}),
        ...(skipped.size > 0 ? { skip: [...skipped] } : {}),
      });
      if (answer.ok) onSaved(answer.value);
      else setProblem(problemText(answer.code));
    } catch {
      setProblem(t('calendars.problem.offline'));
    } finally {
      setBusy(false);
    }
  };
  const more = (shown: number, total: number) =>
    total > shown ? (
      <Typography variant="caption" color="text.secondary" component="div" sx={{ py: 0.5 }}>
        {t('calendars.manager.review.more', { count: total - shown })}
      </Typography>
    ) : null;
  const tile = (value: number, label: string) => (
    <Box sx={{ bgcolor: 'action.hover', borderRadius: 1, p: 0.75, textAlign: 'center' }}>
      <Typography sx={{ fontWeight: 500 }}>{value}</Typography>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
    </Box>
  );
  const taskLine = (task: ReviewTask) => (
    <Tick
      key={task.taskId}
      checked={!leftOut.has(task.taskId)}
      onChange={(on) => setLeftOut((was) => toggle(was, task.taskId, on))}
      title={task.title || t('task.untitled')}
      second={rowDate(task.date, today)}
    />
  );
  const eventLine = (event: ReviewEvent) => (
    <Tick
      key={event.eventId}
      checked={!skipped.has(event.eventId)}
      onChange={(on) => setSkipped((was) => toggle(was, event.eventId, on))}
      title={event.title || t('calendars.event.untitled')}
      second={rowDate(event.date, today)}
    />
  );
  return (
    <Shell
      open={link !== null}
      phone={phone}
      title={t('calendars.manager.review.title')}
      onClose={busy ? () => undefined : onClose}
      actions={
        <>
          <Button onClick={onClose} disabled={busy} fullWidth={phone}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="contained"
            disableElevation
            fullWidth={phone}
            disabled={busy || review === undefined}
            onClick={() => void save()}
          >
            {saveLabel}
          </Button>
        </>
      }
    >
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        {t('calendars.manager.review.subtitle', {
          calendar: link?.name || t('calendars.untitled'),
          tag: tagName,
        })}
      </Typography>
      {review === undefined && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', py: 2 }} role="status">
          <CircularProgress size={20} />
          <Typography variant="body2">{t('calendars.manager.review.loading')}</Typography>
        </Stack>
      )}
      {review === null && (
        <Alert severity="info" variant="outlined">
          {readProblem ?? t('calendars.manager.review.failed')}
        </Alert>
      )}
      {review && (
        <Box sx={{ maxHeight: phone ? '55vh' : 420, overflowY: 'auto' }}>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 0.75, mb: 1 }}>
            {tile(review.createCount, t('calendars.manager.review.create'))}
            {tile(review.importCount, t('calendars.manager.review.import'))}
            {tile(review.skipCount, t('calendars.manager.review.skipped'))}
          </Box>
          {review.createCount + review.importCount === 0 ? (
            <Typography variant="body2" color="text.secondary">
              {t('calendars.manager.review.empty')}
            </Typography>
          ) : (
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.5 }}>
              {t('calendars.manager.review.hint')}
            </Typography>
          )}
          {review.pairs > 0 && (
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.5 }}>
              {t('calendars.manager.review.pairs', { count: review.pairs })}
            </Typography>
          )}
          {review.create.length > 0 && (
            <Box
              component="section"
              aria-label={t('calendars.manager.review.createHeading')}
              sx={{ mt: 1 }}
            >
              <Typography variant="caption" color="text.secondary" component="h3">
                {t('calendars.manager.review.createHeading')}
              </Typography>
              {review.create.map(taskLine)}
              {more(review.create.length, review.createCount)}
            </Box>
          )}
          {review.import.length > 0 && (
            <Box
              component="section"
              aria-label={t('calendars.manager.review.importHeading')}
              sx={{ mt: 1 }}
            >
              <Typography variant="caption" color="text.secondary" component="h3">
                {t('calendars.manager.review.importHeading')}
              </Typography>
              {review.import.map(eventLine)}
              {more(review.import.length, review.importCount)}
            </Box>
          )}
          {review.skip.length > 0 && (
            <Box sx={{ mt: 1 }}>
              <Button size="small" sx={{ px: 0 }} onClick={() => setShowSkipped((was) => !was)}>
                {showSkipped
                  ? t('calendars.manager.review.hideSkipped')
                  : t('calendars.manager.review.showSkipped')}
              </Button>
              {showSkipped && (
                <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                  {review.skip.map((event) => (
                    <Box
                      component="li"
                      key={event.eventId}
                      sx={{ py: 0.5, borderTop: 1, borderColor: 'divider' }}
                    >
                      <Typography variant="body2">
                        {event.title || t('calendars.event.untitled')}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {[
                          rowDate(event.date, today),
                          reasonText({ reason: event.reason, calendar: link?.name ?? '' }),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Typography>
                    </Box>
                  ))}
                  {more(review.skip.length, review.skipCount)}
                </Box>
              )}
            </Box>
          )}
        </Box>
      )}
      <ProblemAlert problem={problem} />
    </Shell>
  );
}

/**
 * Clean up (spec: Safety nets): the count of PeckList's events on the calendar first, and what it
 * keeps and why, then the calendar turns Off and they are deleted in the background.
 */
export function CleanUpDialog({
  api,
  link,
  phone,
  onClose,
  onStarted,
}: {
  api: CalendarManagerApi;
  link: CalendarLinkInfo | null;
  phone: boolean;
  onClose: () => void;
  onStarted: (link: CalendarLinkInfo) => void;
}) {
  const [count, setCount] = useState<CleanupCount | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const linkId = link?.id ?? null;
  useEffect(() => {
    if (!linkId) return;
    let live = true;
    api.cleanupCount(linkId).then(
      (answer) => {
        if (!live) return;
        setCount(answer.ok ? answer.value : null);
        if (!answer.ok) setProblem(refusalText(answer.code));
      },
      () => {
        if (live) setCount(null);
      },
    );
    return () => {
      live = false;
    };
  }, [api, linkId]);
  const confirm = async () => {
    if (!link) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await api.cleanup(link.id);
      if (answer.ok) onStarted(answer.value);
      else setProblem(refusalText(answer.code));
    } catch {
      setProblem(t('calendars.problem.offline'));
    } finally {
      setBusy(false);
    }
  };
  const name = link?.name || t('calendars.untitled');
  return (
    <Shell
      open={link !== null}
      phone={phone}
      title={t('calendars.manager.cleanup.title', { calendar: name })}
      onClose={busy ? () => undefined : onClose}
      actions={
        <>
          <Button onClick={onClose} disabled={busy} fullWidth={phone}>
            {t('common.cancel')}
          </Button>
          <Button
            color="error"
            variant="outlined"
            fullWidth={phone}
            disabled={busy || !count}
            onClick={() => void confirm()}
          >
            {t('calendars.manager.cleanup.confirm', { count: count?.events ?? 0 })}
          </Button>
        </>
      }
    >
      {count === undefined && (
        <Typography variant="body2" color="text.secondary" role="status">
          {t('calendars.manager.cleanup.counting')}
        </Typography>
      )}
      {count === null && !problem && (
        <Typography variant="body2" color="error">
          {t('calendars.manager.cleanup.failed')}
        </Typography>
      )}
      {count && (
        <Stack spacing={1}>
          <Typography variant="body2">
            {count.events > 0
              ? t('calendars.manager.cleanup.body', { count: count.events })
              : t('calendars.manager.cleanup.none')}
          </Typography>
          {(count.keptFromCalendar > 0 || count.keptMissing > 0 || count.keptOthers > 0) && (
            <Box sx={{ typography: 'body2', color: 'text.secondary' }}>
              {count.keptFromCalendar > 0 && (
                <div>
                  {t('calendars.manager.cleanup.keptFromCalendar', {
                    count: count.keptFromCalendar,
                  })}
                </div>
              )}
              {count.keptMissing > 0 && (
                <div>
                  {t('calendars.manager.cleanup.keptMissing', { count: count.keptMissing })}
                </div>
              )}
              {count.keptOthers > 0 && (
                <div>{t('calendars.manager.cleanup.keptOthers', { count: count.keptOthers })}</div>
              )}
            </Box>
          )}
        </Stack>
      )}
      <ProblemAlert problem={problem} />
    </Shell>
  );
}

/**
 * Delete this calendar (a calendar PeckList made): its name and how many events go with it, said
 * before anything happens, and that it can't be undone. A calendar already deleted outside
 * PeckList (paused as gone) is only removed here. Tasks stay either way.
 */
export function DeleteCalendarDialog({
  api,
  link,
  where,
  phone,
  onClose,
  onDone,
}: {
  api: CalendarManagerApi;
  /** The calendar; null when closed. */
  link: CalendarLinkInfo | null;
  /** Where it is, for the words: "Google Calendar", or the CalDAV account's name. */
  where: string;
  phone: boolean;
  onClose: () => void;
  /** Deleted (or, when gone, removed): the link is no longer the server's. */
  onDone: (link: CalendarLinkInfo, removed: boolean) => void;
}) {
  const gone = link?.pauseReason === 'calendar_gone';
  // undefined while counting, null when it couldn't be counted (deleting still deletes them all).
  const [count, setCount] = useState<number | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const linkId = link?.id ?? null;
  useEffect(() => {
    if (!linkId || gone) return;
    let live = true;
    api.deleteCount(linkId).then(
      (answer) => {
        if (live) setCount(answer.ok ? answer.value.events : null);
      },
      () => {
        if (live) setCount(null);
      },
    );
    return () => {
      live = false;
    };
  }, [api, linkId, gone]);
  const confirm = async () => {
    if (!link) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = gone ? await api.remove(link.id) : await api.deleteCalendar(link.id);
      if (answer.ok) onDone(link, gone);
      else setProblem(refusalText(answer.code));
    } catch {
      setProblem(t('calendars.problem.offline'));
    } finally {
      setBusy(false);
    }
  };
  const name = link?.name || t('calendars.untitled');
  return (
    <Shell
      open={link !== null}
      phone={phone}
      title={t('calendars.delete.title', { calendar: name })}
      onClose={busy ? () => undefined : onClose}
      actions={
        <>
          <Button onClick={onClose} disabled={busy} fullWidth={phone}>
            {t('common.cancel')}
          </Button>
          <Button
            color="error"
            variant="outlined"
            fullWidth={phone}
            disabled={busy || (!gone && count === undefined)}
            onClick={() => void confirm()}
          >
            {gone ? t('calendars.row.remove') : t('calendars.delete.confirm')}
          </Button>
        </>
      }
    >
      <Stack spacing={1} sx={{ minHeight: '3em' }}>
        {gone ? (
          <Typography variant="body2">{t('calendars.delete.gone')}</Typography>
        ) : count === undefined ? (
          <Typography variant="body2" color="text.secondary" role="status">
            {t('calendars.delete.counting')}
          </Typography>
        ) : (
          <>
            <Typography variant="body2">
              {count === null
                ? t('calendars.delete.uncounted', { calendar: name, where })
                : t('calendars.delete.body', { count, calendar: name, where })}
            </Typography>
            <Typography variant="body2" color="error">
              {t('calendars.delete.permanent')}
            </Typography>
          </>
        )}
        <ProblemAlert problem={problem} />
      </Stack>
    </Shell>
  );
}
