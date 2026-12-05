import { Box, Button, ButtonBase, Checkbox, IconButton, Typography } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import type { ReactNode } from 'react';
import type { ManagerItem } from '../../../ports/calendarManager.ts';
import { useLongPress } from '../../hooks/useLongPress.ts';
import { t } from '../../i18n/i18n.ts';
import {
  AlertIcon,
  CalendarEventIcon,
  CheckIcon,
  ClockIcon,
  EyeOffIcon,
  MoreIcon,
} from '../../icons/icons.tsx';
import { actionText, reasonText, rowDate, stateText, untitled } from './managerText.ts';
import { inlineAction, type RowAction } from './model.ts';

/** A row's state as the mockups draw it: a round icon in the state's colour. */
export function StateIcon({ item, size = 22 }: { item: ManagerItem; size?: number }) {
  const theme = useTheme();
  const tone =
    item.state === 'synced'
      ? theme.palette.success.main
      : item.state === 'attention'
        ? theme.palette.warning.main
        : theme.palette.text.secondary;
  const icon =
    item.state === 'synced' ? (
      <CheckIcon sx={{ fontSize: size * 0.64 }} />
    ) : item.state === 'waiting' ? (
      <ClockIcon sx={{ fontSize: size * 0.64 }} />
    ) : item.state === 'left_out' ? (
      <EyeOffIcon sx={{ fontSize: size * 0.64 }} />
    ) : item.state === 'attention' ? (
      <AlertIcon sx={{ fontSize: size * 0.64 }} />
    ) : (
      <CalendarEventIcon sx={{ fontSize: size * 0.64 }} />
    );
  return (
    <Box
      role="img"
      aria-label={stateText(item.state)}
      sx={{
        width: size,
        height: size,
        borderRadius: '50%',
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: tone,
        bgcolor: alpha(tone, theme.palette.mode === 'dark' ? 0.22 : 0.12),
      }}
    >
      {icon}
    </Box>
  );
}

/** Chosen rows for a mass action (plan: bulk bar on desktop, long press on a phone). */
export interface RowSelection {
  selected: ReadonlySet<string>;
  /** Every row the filter matches is chosen, shown or not. */
  all: boolean;
  /** Phone: a tap chooses a row instead of opening it. */
  selecting: boolean;
  onToggle: (item: ManagerItem) => void;
  /** A section's header box: choose or unchoose all its shown rows. */
  onToggleMany: (items: readonly ManagerItem[], on: boolean) => void;
  /** Phone: a long press on a row starts choosing with it. */
  onStart: (item: ManagerItem) => void;
}

interface RowsProps {
  title: string;
  items: readonly ManagerItem[];
  /** Show which calendar each row is on (no calendar filter). */
  showCalendar: boolean;
  today: string;
  listName: (id: string | null) => string;
  tagName: (id: string | null) => string;
  /** Open the row's actions: its menu at `anchor` on desktop, its sheet on a phone. */
  onOpen: (item: ManagerItem, anchor: HTMLElement) => void;
  /** The action shown on the row itself (Pair again, Retry, Import anyway). */
  onAction: (item: ManagerItem, action: RowAction) => void;
  /** An action is going: the rows' own actions wait (Dev 1 R5). */
  busy: boolean;
  selection: RowSelection;
}

const muted = { color: 'text.secondary', typography: 'body2' } as const;
const cut = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
} as const;

function InlineAction({
  item,
  busy,
  onAction,
}: Pick<RowsProps, 'onAction' | 'busy'> & { item: ManagerItem }) {
  const action = inlineAction(item);
  if (!action) return null;
  return (
    <Button
      size="small"
      color={item.state === 'attention' ? 'warning' : 'primary'}
      disabled={busy}
      onClick={() => onAction(item, action)}
      sx={{ flexShrink: 0, py: 0, minWidth: 0, fontWeight: 400 }}
    >
      {actionText(action)}
    </Button>
  );
}

/**
 * One section of the desktop table (mockup): a heading with its count, then a row per item. Synced
 * tasks show list, date and tag; calendar-only events show why and date.
 */
export function ManagerTable({
  title,
  items,
  showCalendar,
  today,
  listName,
  tagName,
  onOpen,
  onAction,
  busy,
  selection,
}: RowsProps) {
  const calendarRows = items[0]?.section === 'calendar';
  const columns = showCalendar
    ? '32px minmax(0,1fr) 120px 120px 120px 90px 36px'
    : '32px minmax(0,1fr) 120px 120px 90px 36px';
  const chosen = (item: ManagerItem) => selection.all || selection.selected.has(item.id);
  const chosenHere = items.filter(chosen).length;
  const allHere = items.length > 0 && chosenHere === items.length;
  const cells = (item: ManagerItem): ReactNode[] => {
    const parts: ReactNode[] = [];
    if (showCalendar) parts.push(item.calendar);
    if (calendarRows)
      parts.push(reasonText(item) ?? stateText(item.state), rowDate(item.date, today), '');
    else parts.push(listName(item.listId), rowDate(item.date, today), tagName(item.tagId));
    return parts;
  };
  const headings = [
    ...(showCalendar ? [t('calendars.manager.column.calendar')] : []),
    ...(calendarRows
      ? [t('calendars.manager.column.why'), t('calendars.manager.column.date'), '']
      : [
          t('calendars.manager.column.list'),
          t('calendars.manager.column.date'),
          t('calendars.manager.column.tag'),
        ]),
  ];
  return (
    <Box role="table" aria-label={title}>
      <Box
        role="row"
        sx={{
          display: 'grid',
          gridTemplateColumns: columns,
          gap: 1,
          alignItems: 'center',
          px: 1.5,
          pb: 0.5,
          pt: 1.5,
        }}
      >
        <Box role="columnheader">
          <Checkbox
            size="small"
            sx={{ p: 0.5 }}
            checked={allHere}
            indeterminate={chosenHere > 0 && !allHere}
            disabled={selection.all}
            onChange={() => selection.onToggleMany(items, !allHere)}
            slotProps={{
              input: { 'aria-label': t('calendars.manager.select.page') + ' · ' + title },
            }}
          />
        </Box>
        <Typography role="columnheader" variant="caption" color="text.secondary" sx={cut}>
          {title}
        </Typography>
        {headings.map((heading, index) => (
          <Typography
            key={index}
            role="columnheader"
            variant="caption"
            color="text.secondary"
            sx={cut}
          >
            {heading}
          </Typography>
        ))}
        <span role="columnheader" />
      </Box>
      {items.map((item) => (
        <Box
          key={item.id}
          role="row"
          sx={{
            display: 'grid',
            gridTemplateColumns: columns,
            gap: 1,
            alignItems: 'center',
            px: 1.5,
            minHeight: 40,
            borderTop: 1,
            borderColor: 'divider',
            bgcolor: chosen(item) ? 'action.selected' : undefined,
          }}
        >
          <Box role="cell">
            <Checkbox
              size="small"
              sx={{ p: 0.5 }}
              checked={chosen(item)}
              disabled={selection.all}
              onChange={() => selection.onToggle(item)}
              slotProps={{
                input: {
                  'aria-label': t('calendars.manager.select.row', {
                    title: item.title || untitled(item),
                  }),
                },
              }}
            />
          </Box>
          <Box role="cell" sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
            <StateIcon item={item} />
            <Typography
              sx={{ ...cut, color: item.state === 'left_out' ? 'text.secondary' : 'text.primary' }}
            >
              {item.title || untitled(item)}
            </Typography>
            {item.state === 'waiting' || item.state === 'left_out' ? (
              <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
                {stateText(item.state).toLowerCase()}
              </Typography>
            ) : null}
            <InlineAction item={item} busy={busy} onAction={onAction} />
          </Box>
          {cells(item).map((cell, index) => (
            <Typography key={index} role="cell" sx={{ ...muted, ...cut }}>
              {cell}
            </Typography>
          ))}
          <Box role="cell">
            <IconButton
              size="small"
              aria-haspopup="menu"
              aria-label={t('calendars.manager.rowMenu', { title: item.title })}
              onClick={(click) => onOpen(item, click.currentTarget)}
            >
              <MoreIcon fontSize="small" />
            </IconButton>
          </Box>
        </Box>
      ))}
    </Box>
  );
}

/** One row of the phone list: a tap opens it (or, while choosing, chooses it); a long press starts choosing. */
function PhoneRow({
  item,
  showCalendar,
  today,
  onOpen,
  selection,
}: Pick<RowsProps, 'showCalendar' | 'today' | 'onOpen' | 'selection'> & { item: ManagerItem }) {
  const hold = useLongPress(() => {
    if (!selection.selecting) selection.onStart(item);
  });
  const chosen = selection.all || selection.selected.has(item.id);
  const second =
    item.state === 'attention'
      ? stateText(item.state)
      : item.section === 'calendar'
        ? (reasonText(item) ?? stateText(item.state))
        : item.state === 'synced'
          ? showCalendar
            ? item.calendar
            : ''
          : stateText(item.state);
  const date = rowDate(item.date, today);
  const title = item.title || untitled(item);
  return (
    <Box component="li" sx={{ borderTop: 1, borderColor: 'divider' }}>
      <ButtonBase
        {...hold}
        onClick={(click) => {
          if (!selection.selecting) onOpen(item, click.currentTarget);
          else if (!selection.all) selection.onToggle(item);
        }}
        {...(selection.selecting
          ? { role: 'checkbox', 'aria-checked': chosen, 'aria-label': title }
          : { 'aria-haspopup': 'dialog' as const })}
        sx={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 1.25,
          px: 2,
          py: 1,
          minHeight: 52,
          textAlign: 'left',
          bgcolor: selection.selecting && chosen ? 'action.selected' : undefined,
        }}
      >
        {selection.selecting && (
          <Checkbox
            size="small"
            tabIndex={-1}
            checked={chosen}
            sx={{ p: 0, pointerEvents: 'none' }}
            slotProps={{ input: { 'aria-hidden': true } }}
          />
        )}
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography
            sx={{
              ...cut,
              color: item.state === 'left_out' ? 'text.secondary' : 'text.primary',
            }}
          >
            {title}
          </Typography>
          <Typography
            variant="caption"
            component="div"
            sx={{
              ...cut,
              color: item.state === 'attention' ? 'warning.main' : 'text.secondary',
            }}
          >
            {[date, second].filter(Boolean).join(' · ')}
          </Typography>
        </Box>
        <StateIcon item={item} size={20} />
      </ButtonBase>
    </Box>
  );
}

/**
 * One section of the phone list (mockup): title, a line with the date and the calendar or state,
 * and the state icon. Tapping a row opens its sheet; a long press starts choosing rows.
 */
export function ManagerList({ title, items, showCalendar, today, onOpen, selection }: RowsProps) {
  return (
    <Box component="section" aria-label={title}>
      <Typography
        variant="caption"
        color="text.secondary"
        component="h2"
        sx={{ display: 'block', px: 2, pt: 1.5, pb: 0.5 }}
      >
        {title}
      </Typography>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {items.map((item) => (
          <PhoneRow
            key={item.id}
            item={item}
            showCalendar={showCalendar}
            today={today}
            onOpen={onOpen}
            selection={selection}
          />
        ))}
      </Box>
    </Box>
  );
}
