import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  Menu,
  MenuItem,
  Snackbar,
  Stack,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { getEntity } from '../../../core/collections.ts';
import { visibleLists } from '../../../core/lists.ts';
import { visibleTags } from '../../../core/tags.ts';
import type {
  CalendarManagerApi,
  HistoryEntry,
  ManagerFilter,
  ManagerItem,
  ManagerPage as Page,
  MassAction,
  MassActionName,
  MassResult,
} from '../../../ports/calendarManager.ts';
import type {
  CalendarAccountInfo,
  CalendarLinkInfo,
  CalendarResult,
  CalendarsApi,
} from '../../../ports/calendars.ts';
import { useToday } from '../../hooks/useToday.ts';
import { t } from '../../i18n/i18n.ts';
import {
  CloseIcon,
  FilterIcon,
  MoreIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
} from '../../icons/icons.tsx';
import { Page as AppPage } from '../../layout/Page.tsx';
import { ProblemAlert } from '../../layout/ProblemAlert.tsx';
import { useWorkspace } from '../../store/hooks.ts';
import { useSyncState } from '../../sync/syncContext.ts';
import { accountTitle, pausedText, problemText } from '../calendarText.ts';
import { useCalendarsApi } from '../useCalendarEvents.ts';
import { BulkBar, PhoneBulkBar } from './BulkBar.tsx';
import { GuardDialog, PairDialog, PausedBanner } from './ManagerDialogs.tsx';
import {
  ManagerFilterBar,
  ManagerFilterSheet,
  ManagerPhoneFilters,
  type FilterChoices,
} from './ManagerFilters.tsx';
import { HistoryDialog, HistoryLine } from './ManagerHistory.tsx';
import { ManagerList, ManagerTable, type RowSelection } from './ManagerRows.tsx';
import { managerProblemText } from './managerText.ts';
import {
  CleanUpDialog,
  DeleteCalendarDialog,
  MassActionDialog,
  ReviewDialog,
} from './MassDialogs.tsx';
import {
  actionApplies,
  bySection,
  filterFromSearch,
  massTarget,
  matchingCount,
  safeEventUrl,
  searchFromFilter,
  type RowAction,
} from './model.ts';
import { RowMenu, RowSheet } from './RowActions.tsx';

/** How often the page reads the calendars again while one syncs, and for how long at most (as Settings). */
const SYNC_POLL_MS = 2000;
const SYNC_WATCH_MS = 6 * 60 * 1000;

const SYNCED_STATES = ['synced', 'waiting', 'left_out', 'attention'] as const;
const CALENDAR_STATES = ['shown', 'skipped'] as const;

/**
 * The calendar Sync Manager (spec: PL-134, Sync Manager): every synced task and calendar-only
 * event of the person's calendars, filtered, with each row's actions, paused calendars at the top
 * and the sync history at the foot. Rows can be chosen for a mass action; the header's More has
 * Add tasks, and Review and Clean up for the filtered calendar.
 */
export function CalendarManagerPage() {
  const api = useCalendarsApi();
  // The server said calendar sync is off: Settings says why. Before it says, the page waits.
  const off = useSyncState(
    (state) =>
      state.phase === 'ready' && state.server !== null && state.server.calendarSync !== true,
  );
  if (off || (api && !api.manager)) return <Navigate to="/settings/calendars" replace />;
  if (!api?.manager)
    return (
      <AppPage title={t('calendars.manager.title')} backTo="/settings/calendars">
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
          <CircularProgress size={28} />
        </Box>
      </AppPage>
    );
  return <Manager calendars={api} api={api.manager} />;
}

/** Chosen rows, kept with the filter they were chosen under: a new filter starts with none. */
interface Chosen {
  key: string;
  ids: ReadonlySet<string>;
  all: boolean;
  /** Phone: choosing (long press or Select), so taps choose. */
  selecting: boolean;
}
const none = (key: string): Chosen => ({ key, ids: new Set(), all: false, selecting: false });

const syncingIn = (accounts: readonly CalendarAccountInfo[] | null) =>
  accounts?.some((account) =>
    account.calendars.some((link) => link.syncing && link.mode !== 'off'),
  ) ?? false;

function Manager({ calendars, api }: { calendars: CalendarsApi; api: CalendarManagerApi }) {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const today = useToday();
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filter = useMemo(() => filterFromSearch(params), [params]);
  const filterKey = searchFromFilter(filter).toString();
  const setFilter = useCallback(
    (next: ManagerFilter) => setParams(searchFromFilter(next), { replace: true }),
    [setParams],
  );

  const [accounts, setAccounts] = useState<CalendarAccountInfo[] | null>(null);
  // The rows read for a filter, kept with it: another filter's rows never show as this one's.
  const [loaded, setLoaded] = useState<{ key: string; page: Page } | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [menu, setMenu] = useState<{ item: ManagerItem; anchor: HTMLElement } | null>(null);
  const [sheet, setSheet] = useState<ManagerItem | null>(null);
  const [pairing, setPairing] = useState<ManagerItem | null>(null);
  const [guard, setGuard] = useState<CalendarLinkInfo | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // A mass action's history batch, for the snackbar's Undo.
  const [undoable, setUndoable] = useState<string | null>(null);
  const [chosenState, setChosen] = useState<Chosen>(() => none(filterKey));
  const [mass, setMass] = useState<{ request: MassAction; count: number; key: number } | null>(
    null,
  );
  const [reviewing, setReviewing] = useState<CalendarLinkInfo | null>(null);
  const [cleaning, setCleaning] = useState<CalendarLinkInfo | null>(null);
  const [deleting, setDeleting] = useState<CalendarLinkInfo | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  // The newest read wins: a slow answer for an older filter never replaces a newer one.
  const reads = useRef(0);
  // The same for the history: the newest read wins across filter changes and re-reads (Dev 1 R2).
  const historyReads = useRef(0);
  const page = loaded?.key === filterKey ? loaded.page : null;

  const links = useMemo(
    () =>
      (accounts ?? [])
        .flatMap((account) => account.calendars)
        .filter((link) => link.mode !== 'off'),
    [accounts],
  );
  const filteredLink = filter.link ? (links.find((link) => link.id === filter.link) ?? null) : null;

  const readAccounts = useCallback(async () => {
    try {
      const found = await calendars.list();
      setAccounts(found.accounts);
    } catch {
      setFailed(true);
    }
  }, [calendars]);

  const readItems = useCallback(async () => {
    const read = ++reads.current;
    try {
      const answer = await api.items(filterFromSearch(new URLSearchParams(filterKey)));
      if (read !== reads.current) return;
      setLoaded({ key: filterKey, page: answer });
      setFailed(false);
    } catch {
      if (read === reads.current) setFailed(true);
    }
  }, [api, filterKey]);

  const readHistory = useCallback(async () => {
    const read = ++historyReads.current;
    try {
      const found = await api.history(filter.link ?? null);
      if (read === historyReads.current) setHistory(found.entries);
    } catch {
      if (read === historyReads.current) setHistory([]);
    }
  }, [api, filter.link]);

  const readAll = useCallback(async () => {
    await Promise.all([readAccounts(), readItems(), readHistory()]);
    setHistoryVersion((version) => version + 1);
  }, [readAccounts, readItems, readHistory]);

  useEffect(() => {
    let live = true;
    calendars.list().then(
      (found) => {
        if (live) setAccounts(found.accounts);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [calendars]);
  useEffect(() => {
    const read = ++reads.current;
    api.items(filterFromSearch(new URLSearchParams(filterKey))).then(
      (answer) => {
        if (read !== reads.current) return;
        setLoaded({ key: filterKey, page: answer });
        setFailed(false);
      },
      () => {
        if (read === reads.current) setFailed(true);
      },
    );
  }, [api, filterKey]);
  useEffect(() => {
    let live = true;
    const read = ++historyReads.current;
    api.history(filter.link ?? null).then(
      (found) => {
        if (live && read === historyReads.current) setHistory(found.entries);
      },
      () => {
        if (live && read === historyReads.current) setHistory([]);
      },
    );
    return () => {
      live = false;
    };
  }, [api, filter.link]);

  // Runs go on the server: while one is going, read the calendars again until it ends, then the rows.
  const anySyncing = syncingIn(accounts);
  useEffect(() => {
    if (!anySyncing) return;
    let live = true;
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - started > SYNC_WATCH_MS) {
        window.clearInterval(timer);
        return;
      }
      calendars.list().then(
        (found) => {
          if (!live) return;
          setAccounts(found.accounts);
          if (!syncingIn(found.accounts)) {
            void readItems();
            void readHistory();
          }
        },
        () => undefined,
      );
    }, SYNC_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [anySyncing, calendars, readItems, readHistory]);

  const more = async () => {
    if (!page?.next) return;
    // The next page belongs to the listing its cursor came from: a re-read since (an action, a run
    // ending) starts a new listing, and this page is dropped rather than added to it (Dev 1 R1).
    const from = page;
    setLoadingMore(true);
    try {
      const answer = await api.items(filter, from.next);
      setLoaded((was) =>
        was?.key === filterKey && was.page === from
          ? { key: filterKey, page: { ...answer, items: [...from.items, ...answer.items] } }
          : was,
      );
    } catch {
      setNotice(t('calendars.manager.loadFailed'));
    } finally {
      setLoadingMore(false);
    }
  };

  /** A refusal in words; a gone row or calendar reads everything again. */
  const refused = (code: string) => {
    setNotice(
      code.startsWith('calendar_') && code !== 'calendar_not_found'
        ? problemText(code)
        : managerProblemText(code),
    );
    if (code === 'calendar_not_found') void readAll();
  };

  const run = async <T,>(work: () => Promise<CalendarResult<T>>, done: (value: T) => string) => {
    setBusy(true);
    setUndoable(null);
    try {
      const answer = await work();
      if (answer.ok) {
        setNotice(done(answer.value));
        await readAll();
      } else refused(answer.code);
    } catch {
      setNotice(t('calendars.manager.problem.other'));
    } finally {
      setBusy(false);
    }
  };

  const act = (item: ManagerItem, action: RowAction, eventId?: string) => {
    switch (action) {
      case 'open_task':
        if (item.taskId) navigate(`/today?task=${encodeURIComponent(item.taskId)}`);
        return;
      case 'open_event': {
        const href = safeEventUrl(item.eventUrl);
        if (href) window.open(href, '_blank', 'noopener,noreferrer');
        return;
      }
      case 'pair':
        if (eventId === undefined) {
          setPairing(item);
          return;
        }
        break;
      default:
        break;
    }
    void run(
      () => api.act(item.id, action, eventId),
      () =>
        action === 'leave_out'
          ? t('calendars.manager.done.leftOut')
          : action === 'skip'
            ? t('calendars.manager.done.skipped')
            : t('calendars.manager.done.queued', {
                calendar: item.calendar || t('calendars.untitled'),
              }),
    );
  };

  const undoBatch = (batchId: string) =>
    void run(
      () => api.undo(batchId),
      (result) =>
        result.notUndone > 0
          ? t('calendars.manager.undoneSome', {
              undone: result.undone,
              notUndone: result.notUndone,
            })
          : t('calendars.manager.undone', { undone: result.undone }),
    );
  const undo = (entry: HistoryEntry) => undoBatch(entry.batchId);

  const allow = (link: CalendarLinkInfo) => {
    setGuard(null);
    void run(
      () => api.allowDeletes(link.id),
      () =>
        t('calendars.manager.guard.allowed', { calendar: link.name || t('calendars.untitled') }),
    );
  };

  // Chosen rows belong to the filter they were chosen under.
  const chosen = chosenState.key === filterKey ? chosenState : none(filterKey);
  const choose = (change: (was: Chosen) => Partial<Chosen>) =>
    setChosen((was) => {
      const current = was.key === filterKey ? was : none(filterKey);
      return { ...current, ...change(current) };
    });
  const clearChosen = () => setChosen(none(filterKey));
  const matching = matchingCount(page?.counts ?? {}, filter);
  const chosenCount = chosen.all ? matching : chosen.ids.size;
  const chosenRows = (page?.items ?? []).filter((item) => chosen.ids.has(item.id));
  // "All for this filter": the server skips rows an action doesn't apply to and says how many.
  const applies = (action: MassActionName) =>
    chosen.all || chosenRows.some((item) => actionApplies(action, item));
  const toggle = (item: ManagerItem) =>
    choose((was) => {
      const ids = new Set(was.ids);
      if (!ids.delete(item.id)) ids.add(item.id);
      return { ids, selecting: was.selecting && ids.size > 0 };
    });
  const selection: RowSelection = {
    selected: chosen.ids,
    all: chosen.all,
    selecting: chosen.selecting,
    onToggle: toggle,
    onToggleMany: (items, on) =>
      choose((was) => {
        const ids = new Set(was.ids);
        for (const item of items) {
          if (on) ids.add(item.id);
          else ids.delete(item.id);
        }
        return { ids };
      }),
    onStart: (item) => choose(() => ({ ids: new Set([item.id]), selecting: true })),
  };
  const massOn = (action: MassActionName) =>
    setMass({
      request: { action, target: massTarget(chosen.ids, chosen.all, filter) },
      count: chosenCount,
      key: Date.now(),
    });
  const massDone = (result: MassResult) => {
    setMass(null);
    clearChosen();
    setNotice(
      result.refused > 0
        ? t('calendars.manager.mass.doneRefused', {
            changed: result.changed,
            refused: result.refused,
          })
        : t('calendars.manager.mass.done', { changed: result.changed }),
    );
    setUndoable(result.batchId);
    void readAll();
  };
  const choosing = chosen.all || chosen.ids.size > 0;
  const phoneChoosing = phone && (chosen.selecting || choosing);

  const choices: FilterChoices = useMemo(() => {
    const tagIds = [...new Set(links.map((link) => link.tagId).filter((id): id is string => !!id))];
    return {
      calendars: links.map((link) => ({ id: link.id, name: link.name || t('calendars.untitled') })),
      tags: tagIds
        .map((id) => ({ id, name: getEntity(workspace, 'tags', id)?.name ?? '' }))
        .filter((tag) => tag.name !== ''),
      lists: visibleLists(workspace).map((list) => ({ id: list.id, name: list.name })),
      counts: page?.counts ?? {},
    };
  }, [links, workspace, page?.counts]);

  // Retag offers every tag, synced or not (one no calendar syncs takes the tasks off).
  const allTags = useMemo(
    () => visibleTags(workspace).map((tag) => ({ id: tag.id, name: tag.name })),
    [workspace],
  );
  const listName = (id: string | null) =>
    id ? (getEntity(workspace, 'lists', id)?.name ?? '') : '';
  const tagName = (id: string | null) => (id ? (getEntity(workspace, 'tags', id)?.name ?? '') : '');
  const open = (item: ManagerItem, anchor: HTMLElement) =>
    phone ? setSheet(item) : setMenu({ item, anchor });

  const sections = bySection(page?.items ?? []);
  // Paused calendars at the top; one the person paused and the filter picks has Resume in the header instead.
  const paused = links.filter(
    (link) =>
      link.pausedAt &&
      (link.pauseReason === 'calendar_gone' ||
        (link.mode === 'sync' &&
          (link.pauseReason === 'delete_guard' || link.id !== filteredLink?.id))),
  );
  // Where a calendar is, for the delete's words: Google Calendar, or the CalDAV account's name.
  const whereOf = (link: CalendarLinkInfo | null) => {
    const account = accounts?.find((each) => each.calendars.some((one) => one.id === link?.id));
    if (!account) return '';
    return account.provider === 'google'
      ? t('calendars.delete.whereGoogle')
      : accountTitle(account);
  };
  // The counts are per state under the rest of the filter: a section's heading adds up its states
  // (only the picked one, when the filter picks a state).
  const total = (section: 'synced' | 'calendar') =>
    (section === 'synced' ? SYNCED_STATES : CALENDAR_STATES)
      .filter((state) => !filter.state || state === filter.state)
      .reduce((sum, state) => sum + (page?.counts[state] ?? 0), 0);
  const rowsProps = {
    showCalendar: !filter.link && links.length > 1,
    today,
    listName,
    tagName,
    onOpen: open,
    onAction: act,
    busy,
    selection: { ...selection, selecting: phoneChoosing },
  };
  const Rows = phone ? ManagerList : ManagerTable;

  const syncLinks = links.filter((link) => link.mode === 'sync');
  const moreItems = [
    ...(syncLinks.length > 0
      ? [
          {
            key: 'add',
            label: t('calendars.manager.addTasks'),
            run: () =>
              setMass({
                request: {
                  action: 'add',
                  ...(filteredLink?.mode === 'sync' ? { linkId: filteredLink.id } : {}),
                },
                count: 0,
                key: Date.now(),
              }),
          },
        ]
      : []),
    ...(filteredLink?.mode === 'sync' && filteredLink.tagId
      ? [
          {
            key: 'review',
            label: t('calendars.manager.review.open'),
            run: () => setReviewing(filteredLink),
          },
        ]
      : []),
    ...(filteredLink?.madeByPeckList && !filteredLink.readOnly
      ? [
          {
            key: 'delete',
            label: t('calendars.row.deleteCalendar'),
            run: () => setDeleting(filteredLink),
          },
        ]
      : []),
    ...(filteredLink && !filteredLink.readOnly
      ? [
          {
            key: 'cleanup',
            label: t('calendars.row.cleanup'),
            run: () => setCleaning(filteredLink),
          },
        ]
      : []),
  ];
  const moreButton = moreItems.length > 0 && (
    <IconButton
      aria-label={t('calendars.manager.moreActions')}
      aria-haspopup="menu"
      onClick={(click) => setMoreAnchor(click.currentTarget)}
    >
      <MoreIcon />
    </IconButton>
  );

  const choosingActions = (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
      {!chosen.all && matching > chosen.ids.size && (
        <Button
          size="small"
          color="inherit"
          onClick={() => choose(() => ({ all: true, selecting: true }))}
        >
          {t('calendars.manager.select.everything')}
        </Button>
      )}
      <IconButton aria-label={t('calendars.manager.select.clear')} onClick={clearChosen}>
        <CloseIcon />
      </IconButton>
    </Stack>
  );

  const headerActions = phoneChoosing ? (
    choosingActions
  ) : (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
      {filteredLink?.mode === 'sync' &&
        (phone ? (
          <>
            <IconButton
              aria-label={
                filteredLink.pausedAt ? t('calendars.manager.resume') : t('calendars.manager.pause')
              }
              disabled={busy}
              onClick={() =>
                void run(
                  () =>
                    filteredLink.pausedAt
                      ? api.resume(filteredLink.id)
                      : api.pause(filteredLink.id),
                  (link) =>
                    link.pausedAt ? t('calendars.row.paused') : t('calendars.row.syncing'),
                )
              }
            >
              {filteredLink.pausedAt ? <PlayIcon /> : <PauseIcon />}
            </IconButton>
            <IconButton
              aria-label={t('calendars.manager.syncNow')}
              disabled={busy || filteredLink.syncing}
              onClick={() =>
                void run(
                  () => calendars.syncNow(filteredLink.id),
                  () => t('calendars.row.syncing'),
                )
              }
            >
              <RefreshIcon />
            </IconButton>
          </>
        ) : (
          <>
            <Button
              size="small"
              variant="outlined"
              color="inherit"
              startIcon={filteredLink.pausedAt ? <PlayIcon /> : <PauseIcon />}
              disabled={busy}
              onClick={() =>
                void run(
                  () =>
                    filteredLink.pausedAt
                      ? api.resume(filteredLink.id)
                      : api.pause(filteredLink.id),
                  (link) =>
                    link.pausedAt ? t('calendars.row.paused') : t('calendars.row.syncing'),
                )
              }
            >
              {filteredLink.pausedAt ? t('calendars.manager.resume') : t('calendars.manager.pause')}
            </Button>
            <Button
              size="small"
              variant="outlined"
              color="inherit"
              startIcon={<RefreshIcon />}
              disabled={busy || filteredLink.syncing}
              onClick={() =>
                void run(
                  () => calendars.syncNow(filteredLink.id),
                  () => t('calendars.row.syncing'),
                )
              }
            >
              {t('calendars.manager.syncNow')}
            </Button>
          </>
        ))}
      {phone && (
        <IconButton
          aria-label={t('calendars.manager.filter.more')}
          onClick={() => setFiltersOpen(true)}
        >
          <FilterIcon />
        </IconButton>
      )}
      {moreButton}
    </Stack>
  );

  return (
    <AppPage
      title={
        phoneChoosing
          ? t('calendars.manager.select.count', { count: chosenCount })
          : t('calendars.manager.title')
      }
      backTo="/settings/calendars"
      actions={headerActions}
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}>
        <Box sx={{ px: { xs: 2, sm: 1.5 }, pt: 1.5, pb: 1 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1, minHeight: '1.43em' }}>
            {accounts === null ? '' : t('calendars.manager.inUse', { count: links.length })}
          </Typography>
          {phone ? (
            <ManagerPhoneFilters
              filter={filter}
              choices={choices}
              today={today}
              onChange={setFilter}
            />
          ) : choosing ? (
            <BulkBar
              count={chosenCount}
              matching={matching}
              all={chosen.all}
              applies={applies}
              busy={busy}
              onSelectAll={() => choose(() => ({ all: true }))}
              onClear={clearChosen}
              onAction={massOn}
            />
          ) : (
            <ManagerFilterBar
              filter={filter}
              choices={choices}
              today={today}
              onChange={setFilter}
            />
          )}
        </Box>
        <Stack spacing={1} sx={{ px: { xs: 2, sm: 1.5 } }}>
          <ProblemAlert problem={failed ? t('calendars.manager.loadFailed') : null} />
          {paused.map((link) => (
            <PausedBanner
              key={link.id}
              link={link}
              busy={busy}
              text={pausedText(link)}
              onReview={() => setGuard(link)}
              onAllow={() => allow(link)}
              onResume={() =>
                void run(
                  () => api.resume(link.id),
                  () => t('calendars.row.syncing'),
                )
              }
              onRemove={() => setDeleting(link)}
            />
          ))}
        </Stack>
        <Box sx={{ flexGrow: 1 }}>
          {page === null && !failed && (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
              <CircularProgress size={28} />
            </Box>
          )}
          {page !== null && accounts !== null && links.length === 0 && (
            <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 3 }}>
              {t('calendars.manager.none')}
            </Typography>
          )}
          {page !== null && links.length > 0 && page.items.length === 0 && (
            <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 3 }}>
              {t('calendars.manager.noMatch')}
            </Typography>
          )}
          {sections.synced.length > 0 && (
            <Rows
              {...rowsProps}
              title={t('calendars.manager.section.synced', { count: total('synced') })}
              items={sections.synced}
            />
          )}
          {sections.calendar.length > 0 && (
            <Rows
              {...rowsProps}
              title={t('calendars.manager.section.calendar', { count: total('calendar') })}
              items={sections.calendar}
            />
          )}
          {page?.next && (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 1.5 }}>
              <Button onClick={() => void more()} disabled={loadingMore}>
                {t('calendars.manager.more')}
              </Button>
            </Box>
          )}
        </Box>
        <HistoryLine
          entries={history}
          today={today}
          busy={busy}
          onOpen={() => setHistoryOpen(true)}
          onUndo={undo}
        />
        {phoneChoosing && <PhoneBulkBar applies={applies} busy={busy} onAction={massOn} />}
      </Box>
      <RowMenu
        item={menu?.item ?? null}
        anchor={menu?.anchor ?? null}
        busy={busy}
        onClose={() => setMenu(null)}
        onAction={act}
      />
      <RowSheet
        item={sheet}
        busy={busy}
        onClose={() => setSheet(null)}
        onAction={act}
        onSelect={selection.onStart}
      />
      <Menu anchorEl={moreAnchor} open={moreAnchor !== null} onClose={() => setMoreAnchor(null)}>
        {moreItems.map((item) => (
          <MenuItem
            key={item.key}
            onClick={() => {
              setMoreAnchor(null);
              item.run();
            }}
          >
            {item.label}
          </MenuItem>
        ))}
      </Menu>
      <MassActionDialog
        key={mass?.key ?? 'none'}
        api={api}
        request={mass?.request ?? null}
        count={mass?.count ?? 0}
        phone={phone}
        tags={allTags}
        lists={choices.lists}
        calendars={syncLinks.map((link) => ({
          id: link.id,
          name: link.name || t('calendars.untitled'),
        }))}
        onClose={() => setMass(null)}
        onDone={massDone}
      />
      <ReviewDialog
        key={reviewing ? `review-${reviewing.id}` : 'review'}
        calendars={calendars}
        api={api}
        link={reviewing}
        tagId={reviewing?.tagId ?? ''}
        tagName={tagName(reviewing?.tagId ?? null)}
        listId={reviewing?.listId ?? undefined}
        saveLabel={t('calendars.manager.review.save')}
        today={today}
        phone={phone}
        onClose={() => setReviewing(null)}
        onSaved={(link) => {
          setReviewing(null);
          setNotice(
            t('calendars.manager.review.saved', {
              calendar: link.name || t('calendars.untitled'),
            }),
          );
          void readAll();
        }}
      />
      <DeleteCalendarDialog
        key={deleting ? `delete-${deleting.id}` : 'delete'}
        api={api}
        link={deleting}
        where={whereOf(deleting)}
        phone={phone}
        onClose={() => setDeleting(null)}
        onDone={(link, removed) => {
          setDeleting(null);
          const calendar = link.name || t('calendars.untitled');
          setNotice(
            removed
              ? t('calendars.removed', { calendar })
              : t('calendars.delete.done', { calendar }),
          );
          // The calendar's rows went with it: show every calendar again.
          if (filter.link === link.id) setFilter({});
          void readAll();
        }}
      />
      <CleanUpDialog
        key={cleaning ? `cleanup-${cleaning.id}` : 'cleanup'}
        api={api}
        link={cleaning}
        phone={phone}
        onClose={() => setCleaning(null)}
        onStarted={(link) => {
          setCleaning(null);
          setNotice(
            t('calendars.manager.cleanup.started', {
              calendar: link.name || t('calendars.untitled'),
            }),
          );
          void readAll();
        }}
      />
      <PairDialog
        key={pairing?.id ?? 'none'}
        api={api}
        item={pairing}
        loaded={page?.items ?? []}
        today={today}
        phone={phone}
        onClose={() => setPairing(null)}
        onPair={(item, eventId) => {
          setPairing(null);
          act(item, 'pair', eventId);
        }}
      />
      <GuardDialog
        link={guard}
        busy={busy}
        phone={phone}
        onClose={() => setGuard(null)}
        onAllow={allow}
        onShow={(link) => {
          setGuard(null);
          setFilter({ link: link.id });
        }}
      />
      <HistoryDialog
        api={api}
        open={historyOpen}
        linkId={filter.link ?? null}
        today={today}
        phone={phone}
        busy={busy}
        version={historyVersion}
        onClose={() => setHistoryOpen(false)}
        onUndo={undo}
      />
      <ManagerFilterSheet
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        filter={filter}
        choices={choices}
        today={today}
        onChange={setFilter}
      />
      <Snackbar
        open={notice !== null}
        autoHideDuration={undoable ? 8000 : 5000}
        onClose={() => {
          setNotice(null);
          setUndoable(null);
        }}
        message={notice ?? ''}
        {...(undoable
          ? {
              action: (
                <Button
                  color="inherit"
                  size="small"
                  onClick={() => {
                    const batch = undoable;
                    setNotice(null);
                    setUndoable(null);
                    undoBatch(batch);
                  }}
                >
                  {t('common.undo')}
                </Button>
              ),
            }
          : {})}
      />
    </AppPage>
  );
}
