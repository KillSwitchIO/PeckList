import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Radio,
  RadioGroup,
  Typography,
} from '@mui/material';
import { useEffect, useState } from 'react';
import type { CalendarManagerApi, ManagerItem } from '../../../ports/calendarManager.ts';
import type { CalendarLinkInfo } from '../../../ports/calendars.ts';
import { t } from '../../i18n/i18n.ts';
import { rowDate } from './managerText.ts';

/** The most pages Pair again reads to find a task's candidate events. */
const MOST_PAGES = 20;

/** The task's candidate rows: those loaded, and the rest read from the calendar's rows. */
async function findCandidates(
  api: CalendarManagerApi,
  item: ManagerItem,
  have: readonly ManagerItem[],
): Promise<ManagerItem[]> {
  const wanted = new Set(item.candidates ?? []);
  const rows = new Map(have.map((row) => [row.id, row]));
  let cursor: string | null = null;
  try {
    for (let page = 0; page < MOST_PAGES && rows.size < wanted.size; page++) {
      const answer = await api.items({ link: item.linkId, section: 'calendar' }, cursor);
      for (const row of answer.items) if (wanted.has(row.id)) rows.set(row.id, row);
      cursor = answer.next;
      if (!cursor) break;
    }
  } catch {
    // What was found is still offered.
  }
  return [...rows.values()];
}

/**
 * Pair again (spec: F14): the task's events that could be its own, to pick one. The candidates
 * are calendar rows of the same calendar; those not loaded yet are read from the server. Keyed by
 * the row, so each opening starts fresh.
 */
export function PairDialog({
  api,
  item,
  loaded,
  today,
  phone,
  onClose,
  onPair,
}: {
  api: CalendarManagerApi;
  item: ManagerItem | null;
  loaded: readonly ManagerItem[];
  today: string;
  phone: boolean;
  onClose: () => void;
  onPair: (item: ManagerItem, eventRowId: string) => void;
}) {
  const [fetched, setFetched] = useState<ManagerItem[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const wanted = item?.candidates ?? [];
  const have = loaded.filter((row) => wanted.includes(row.id));
  const complete = have.length === new Set(wanted).size;
  useEffect(() => {
    if (!item || complete) return;
    let live = true;
    findCandidates(api, item, have).then(
      (rows) => {
        if (live) setFetched(rows);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
    // Read once per opening (the dialog is keyed by its row); later loads of the list don't restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, item, complete]);
  const found = !item ? null : complete ? have : fetched;
  return (
    <Dialog open={item !== null} onClose={onClose} fullWidth maxWidth="xs" fullScreen={phone}>
      <DialogTitle>{t('calendars.manager.pair.title', { title: item?.title ?? '' })}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {t('calendars.manager.pair.hint')}
        </Typography>
        {found === null ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
            <CircularProgress size={24} />
          </Box>
        ) : found.length === 0 ? (
          <Typography variant="body2">{t('calendars.manager.pair.none')}</Typography>
        ) : (
          <RadioGroup value={picked ?? ''} onChange={(event) => setPicked(event.target.value)}>
            {found.map((row) => (
              <FormControlLabel
                key={row.id}
                value={row.id}
                control={<Radio />}
                label={
                  <span>
                    {row.title || t('calendars.event.untitled')}
                    <Typography component="span" variant="body2" color="text.secondary">
                      {` · ${rowDate(row.date, today)}`}
                    </Typography>
                  </span>
                }
              />
            ))}
          </RadioGroup>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button
          variant="contained"
          disabled={!item || !picked}
          onClick={() => item && picked && onPair(item, picked)}
        >
          {t('calendars.manager.pair.confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * The delete guard's pause (mockup, spec: Safety nets): how much the run would have deleted, and
 * Allow once or Keep paused. "Show this calendar's tasks" filters the manager to it.
 */
export function GuardDialog({
  link,
  busy,
  phone,
  onClose,
  onAllow,
  onShow,
}: {
  link: CalendarLinkInfo | null;
  busy: boolean;
  phone: boolean;
  onClose: () => void;
  onAllow: (link: CalendarLinkInfo) => void;
  onShow: (link: CalendarLinkInfo) => void;
}) {
  const name = link?.name || t('calendars.untitled');
  return (
    <Dialog open={link !== null} onClose={onClose} fullWidth maxWidth="xs" fullScreen={phone}>
      <DialogTitle>{t('calendars.manager.guard.title')}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          {t('calendars.manager.guard.body', { calendar: name })}
        </Typography>
        <Box
          sx={{
            border: 1,
            borderColor: 'divider',
            borderRadius: 1,
            px: 1.5,
            py: 1,
            typography: 'body2',
          }}
        >
          <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>{t('calendars.manager.guard.events')}</span>
            <span>{link?.guardEvents ?? 0}</span>
          </Box>
          <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>{t('calendars.manager.guard.tasks')}</span>
            <span>{link?.guardTasks ?? 0}</span>
          </Box>
          <Button
            size="small"
            sx={{ px: 0, mt: 0.5, minWidth: 0 }}
            onClick={() => link && onShow(link)}
          >
            {t('calendars.manager.guard.showAll')}
          </Button>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('calendars.manager.guard.keepPaused')}</Button>
        <Button
          color="error"
          variant="outlined"
          disabled={busy}
          onClick={() => link && onAllow(link)}
        >
          {t('calendars.manager.guard.allowOnce')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** A paused calendar at the top of the manager: the guard's with Review and Allow once, the person's with Resume. */
export function PausedBanner({
  link,
  busy,
  text,
  onReview,
  onAllow,
  onResume,
  onRemove,
}: {
  link: CalendarLinkInfo;
  busy: boolean;
  text: string;
  onReview: () => void;
  onAllow: () => void;
  onResume: () => void;
  /** A calendar deleted elsewhere: forget it here. */
  onRemove: () => void;
}) {
  const guard = link.pauseReason === 'delete_guard';
  const gone = link.pauseReason === 'calendar_gone';
  return (
    <Alert
      severity={guard || gone ? 'warning' : 'info'}
      variant="outlined"
      action={
        gone ? (
          <Button color="inherit" size="small" disabled={busy} onClick={onRemove}>
            {t('calendars.row.remove')}
          </Button>
        ) : guard ? (
          <>
            <Button color="inherit" size="small" onClick={onReview}>
              {t('calendars.manager.guard.review')}
            </Button>
            <Button color="inherit" size="small" disabled={busy} onClick={onAllow}>
              {t('calendars.manager.guard.allowOnce')}
            </Button>
          </>
        ) : (
          <Button color="inherit" size="small" disabled={busy} onClick={onResume}>
            {t('calendars.manager.resume')}
          </Button>
        )
      }
    >
      {`${link.name || t('calendars.untitled')}: ${text}`}
    </Alert>
  );
}
