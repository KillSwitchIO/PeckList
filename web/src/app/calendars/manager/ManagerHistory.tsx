import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from '@mui/material';
import { useEffect, useState } from 'react';
import { localDateTimeOf, localTimeZone } from '../../../core/dates.ts';
import type { CalendarManagerApi, HistoryEntry } from '../../../ports/calendarManager.ts';
import { formatWhen } from '../../format.ts';
import { t } from '../../i18n/i18n.ts';
import { HistoryIcon } from '../../icons/icons.tsx';
import { entryCounts, entryTitle, runCountsText } from './managerText.ts';
import { historyTitles } from './model.ts';

/** When an entry happened, as Settings says it ("2 min ago", "Yesterday, 9:12"). */
function useWhen(today: string) {
  const zone = localTimeZone();
  return (instant: string) => formatWhen(localDateTimeOf(instant, zone), today);
}

/**
 * The foot of the manager (mockup): the last run's changes, History, and Undo for the newest
 * action that can still be undone.
 */
export function HistoryLine({
  entries,
  today,
  busy,
  onOpen,
  onUndo,
}: {
  /** The first page of the history for what the manager shows, or null while it loads. */
  entries: readonly HistoryEntry[] | null;
  today: string;
  busy: boolean;
  onOpen: () => void;
  onUndo: (entry: HistoryEntry) => void;
}) {
  const when = useWhen(today);
  const run = entries?.find((entry) => entry.kind === 'run') ?? null;
  const undoable = entries?.find((entry) => entry.kind === 'action' && entry.canUndo) ?? null;
  const text =
    entries === null
      ? ''
      : run === null
        ? t('calendars.manager.history.none')
        : run.action === 'guard'
          ? t('calendars.manager.history.lastGuard', { when: when(run.at) })
          : t('calendars.manager.history.last', {
              when: when(run.at),
              what: runCountsText(run.summary),
            });
  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        px: 1.5,
        minHeight: 44,
        borderTop: 1,
        borderColor: 'divider',
        bgcolor: 'action.hover',
        color: 'text.secondary',
        typography: 'body2',
      }}
    >
      <HistoryIcon fontSize="small" />
      <Box
        sx={{
          flexGrow: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {text}
      </Box>
      <Button size="small" onClick={onOpen} sx={{ flexShrink: 0 }}>
        {t('calendars.manager.history.open')}
      </Button>
      {undoable && (
        <Button
          size="small"
          disabled={busy}
          onClick={() => onUndo(undoable)}
          sx={{ flexShrink: 0 }}
        >
          {t('calendars.manager.history.undo')}
        </Button>
      )}
    </Box>
  );
}

/** Thirty days of runs and actions, newest first, each action with its own Undo while it has one. */
export function HistoryDialog({
  api,
  open,
  linkId,
  today,
  phone,
  busy,
  onClose,
  onUndo,
  version,
}: {
  api: CalendarManagerApi;
  open: boolean;
  linkId: string | null;
  today: string;
  phone: boolean;
  busy: boolean;
  onClose: () => void;
  onUndo: (entry: HistoryEntry) => void;
  /** Changes after an Undo, so the list is read again. */
  version: number;
}) {
  const when = useWhen(today);
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    api.history(linkId).then(
      (page) => {
        if (!live) return;
        setEntries(page.entries);
        setNext(page.next);
        setFailed(false);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [api, open, linkId, version]);
  const more = async () => {
    if (!next) return;
    try {
      const page = await api.history(linkId, next);
      setEntries((was) => [...(was ?? []), ...page.entries]);
      setNext(page.next);
    } catch {
      setFailed(true);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" fullScreen={phone} scroll="paper">
      <DialogTitle>{t('calendars.manager.history.title')}</DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {t('calendars.manager.history.kept')}
        </Typography>
        {failed && (
          <Typography variant="body2" color="error">
            {t('calendars.manager.history.loadFailed')}
          </Typography>
        )}
        {entries === null && !failed && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
            <CircularProgress size={24} />
          </Box>
        )}
        {entries?.length === 0 && (
          <Typography variant="body2">{t('calendars.manager.history.empty')}</Typography>
        )}
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {entries?.map((entry) => {
            const titles = historyTitles(entry.summary);
            return (
              <Box
                component="li"
                key={entry.id}
                sx={{
                  display: 'flex',
                  gap: 1,
                  py: 1,
                  borderTop: 1,
                  borderColor: 'divider',
                  alignItems: 'flex-start',
                }}
              >
                <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                  <Typography variant="body2">
                    {`${entryTitle(entry)} · ${entry.calendar || t('calendars.untitled')}`}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" component="div">
                    {`${when(entry.at)} · ${entryCounts(entry)}`}
                  </Typography>
                  {titles.length > 0 && (
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      component="div"
                      sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {titles.slice(0, 3).join(', ')}
                      {titles.length > 3
                        ? `, ${t('calendars.manager.history.titlesMore', { count: titles.length - 3 })}`
                        : ''}
                    </Typography>
                  )}
                </Box>
                {entry.canUndo && (
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() => onUndo(entry)}
                    sx={{ flexShrink: 0 }}
                  >
                    {t('calendars.manager.history.undo')}
                  </Button>
                )}
              </Box>
            );
          })}
        </Box>
        {next && (
          <Button size="small" onClick={() => void more()} sx={{ mt: 1 }}>
            {t('calendars.manager.more')}
          </Button>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.close')}</Button>
      </DialogActions>
    </Dialog>
  );
}
