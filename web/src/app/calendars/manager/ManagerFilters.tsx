import {
  Box,
  Button,
  InputAdornment,
  ListItemText,
  Menu,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';
import { addDays } from '../../../core/dates.ts';
import {
  MANAGER_STATES,
  type ManagerFilter,
  type ManagerState,
} from '../../../ports/calendarManager.ts';
import { t } from '../../i18n/i18n.ts';
import { ChevronDownIcon, SearchIcon } from '../../icons/icons.tsx';
import { BottomSheet } from '../../layout/BottomSheet.tsx';
import { stateText } from './managerText.ts';

export interface FilterOption {
  id: string;
  name: string;
}

/** The choices the filters offer, from the person's calendars, tags and lists. */
export interface FilterChoices {
  calendars: FilterOption[];
  tags: FilterOption[];
  lists: FilterOption[];
  counts: Partial<Record<ManagerState, number>>;
}

/** A change to some parts of the filter; `undefined` takes a part away. */
type FilterPatch = { [K in keyof ManagerFilter]?: ManagerFilter[K] | undefined };

type DatePreset = 'any' | 'fromToday' | 'next7' | 'next30' | 'beforeToday';

const PRESETS: readonly DatePreset[] = ['any', 'fromToday', 'next7', 'next30', 'beforeToday'];

/** A date preset as the filter's `from` and `to`. */
function presetRange(preset: DatePreset, today: string): Pick<ManagerFilter, 'from' | 'to'> {
  switch (preset) {
    case 'fromToday':
      return { from: today };
    case 'next7':
      return { from: today, to: addDays(today, 6) };
    case 'next30':
      return { from: today, to: addDays(today, 29) };
    case 'beforeToday':
      return { to: addDays(today, -1) };
    default:
      return {};
  }
}

/** Which preset the filter's range is, or null for a range none of them makes. */
function presetOf(filter: ManagerFilter, today: string): DatePreset | null {
  return (
    PRESETS.find((preset) => {
      const range = presetRange(preset, today);
      return range.from === filter.from && range.to === filter.to;
    }) ?? null
  );
}

const PRESET_TEXT = {
  any: 'calendars.manager.filter.anyDate',
  fromToday: 'calendars.manager.filter.fromToday',
  next7: 'calendars.manager.filter.next7',
  next30: 'calendars.manager.filter.next30',
  beforeToday: 'calendars.manager.filter.beforeToday',
} as const;

/** A dropdown button, as the mockup's filter bar draws them: a label and a chevron, one width class. */
function FilterPick<T extends string>({
  label,
  value,
  options,
  onPick,
  fullWidth = false,
}: {
  label: string;
  value: T | undefined;
  options: readonly { id: T | undefined; name: string }[];
  onPick: (value: T | undefined) => void;
  fullWidth?: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const current = options.find((option) => option.id === value)?.name ?? options[0]?.name ?? '';
  return (
    <>
      <Button
        size="small"
        variant="outlined"
        color="inherit"
        aria-haspopup="menu"
        aria-label={`${label}: ${current}`}
        endIcon={<ChevronDownIcon fontSize="small" />}
        onClick={(click) => setAnchor(click.currentTarget)}
        fullWidth={fullWidth}
        sx={{
          color: 'text.secondary',
          borderColor: 'divider',
          fontWeight: 400,
          maxWidth: fullWidth ? undefined : 180,
          justifyContent: fullWidth ? 'space-between' : undefined,
          '& .label': { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        }}
      >
        <span className="label">{current}</span>
      </Button>
      <Menu
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        slotProps={{ list: { 'aria-label': label } }}
      >
        {options.map((option) => (
          <MenuItem
            key={option.id ?? ''}
            selected={option.id === value}
            onClick={() => {
              setAnchor(null);
              onPick(option.id);
            }}
          >
            <ListItemText>{option.name}</ListItemText>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

/** The search box: changes reach the filter a moment after typing stops. */
function Search({
  value,
  onChange,
  fullWidth = false,
}: {
  value: string | undefined;
  onChange: (q: string | undefined) => void;
  fullWidth?: boolean;
}) {
  const [text, setText] = useState(value ?? '');
  // The filter changed elsewhere (Clear filters, the address): the box shows it.
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(value ?? '');
  }
  useEffect(() => {
    if (text === (value ?? '')) return;
    const timer = window.setTimeout(() => onChange(text.trim() === '' ? undefined : text), 250);
    return () => window.clearTimeout(timer);
  }, [text, value, onChange]);
  return (
    <TextField
      size="small"
      value={text}
      onChange={(event) => setText(event.target.value)}
      placeholder={t('calendars.manager.filter.search')}
      fullWidth={fullWidth}
      slotProps={{
        htmlInput: { 'aria-label': t('calendars.manager.filter.search'), maxLength: 200 },
        input: {
          startAdornment: (
            <InputAdornment position="start">
              <SearchIcon fontSize="small" />
            </InputAdornment>
          ),
        },
      }}
      sx={{ width: fullWidth ? undefined : 180, '& .MuiInputBase-root': { height: 32 } }}
    />
  );
}

function options(choices: FilterChoices, today: string) {
  return {
    calendars: [
      { id: undefined, name: t('calendars.manager.filter.allCalendars') },
      ...choices.calendars,
    ],
    tags: [{ id: undefined, name: t('calendars.manager.filter.anyTag') }, ...choices.tags],
    lists: [{ id: undefined, name: t('calendars.manager.filter.anyList') }, ...choices.lists],
    states: [
      { id: undefined, name: t('calendars.manager.filter.allStates') },
      ...MANAGER_STATES.map((state) => ({
        id: state,
        name: t('calendars.manager.filter.stateCount', {
          state: stateText(state),
          count: choices.counts[state] ?? 0,
        }),
      })),
    ],
    dates: PRESETS.map((preset) => ({ id: preset, name: t(PRESET_TEXT[preset]) })),
    today,
  };
}

/**
 * The desktop filter bar (mockup): search, calendar, tag, list, state with counts and a date range.
 * Each change replaces the filter; the page keeps it in its address.
 */
export function ManagerFilterBar({
  filter,
  choices,
  today,
  onChange,
}: {
  filter: ManagerFilter;
  choices: FilterChoices;
  today: string;
  onChange: (filter: ManagerFilter) => void;
}) {
  const o = options(choices, today);
  const set = (part: FilterPatch) => onChange(clean({ ...filter, ...part }));
  return (
    <Stack
      direction="row"
      spacing={0.75}
      useFlexGap
      sx={{ flexWrap: 'wrap', alignItems: 'center' }}
    >
      <Search value={filter.q} onChange={(q) => set({ q })} />
      <FilterPick
        label={t('calendars.manager.column.calendar')}
        value={filter.link}
        options={o.calendars}
        onPick={(link) => set({ link })}
      />
      <FilterPick
        label={t('calendars.manager.column.tag')}
        value={filter.tag}
        options={o.tags}
        onPick={(tag) => set({ tag })}
      />
      <FilterPick
        label={t('calendars.manager.column.list')}
        value={filter.list}
        options={o.lists}
        onPick={(list) => set({ list })}
      />
      <FilterPick
        label={t('calendars.manager.filter.allStates')}
        value={filter.state}
        options={o.states}
        onPick={(state) => set({ state })}
      />
      <FilterPick
        label={t('calendars.manager.column.date')}
        value={presetOf(filter, today) ?? undefined}
        options={o.dates}
        onPick={(preset) =>
          set({ from: undefined, to: undefined, ...presetRange(preset ?? 'any', today) })
        }
      />
    </Stack>
  );
}

/** The phone's two filters under the header (mockup): calendar and state. */
export function ManagerPhoneFilters({
  filter,
  choices,
  today,
  onChange,
}: {
  filter: ManagerFilter;
  choices: FilterChoices;
  today: string;
  onChange: (filter: ManagerFilter) => void;
}) {
  const o = options(choices, today);
  const set = (part: FilterPatch) => onChange(clean({ ...filter, ...part }));
  return (
    <Stack direction="row" spacing={0.75} sx={{ overflow: 'hidden' }}>
      <FilterPick
        label={t('calendars.manager.column.calendar')}
        value={filter.link}
        options={o.calendars}
        onPick={(link) => set({ link })}
      />
      <FilterPick
        label={t('calendars.manager.filter.allStates')}
        value={filter.state}
        options={o.states}
        onPick={(state) => set({ state })}
      />
    </Stack>
  );
}

/** The rest of the phone's filters, in a sheet from the header's filter button. */
export function ManagerFilterSheet({
  open,
  onClose,
  filter,
  choices,
  today,
  onChange,
}: {
  open: boolean;
  onClose: () => void;
  filter: ManagerFilter;
  choices: FilterChoices;
  today: string;
  onChange: (filter: ManagerFilter) => void;
}) {
  const o = options(choices, today);
  const set = (part: FilterPatch) => onChange(clean({ ...filter, ...part }));
  const row = (label: string, control: ReactNode) => (
    <Box>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.5 }}>
        {label}
      </Typography>
      {control}
    </Box>
  );
  return (
    <BottomSheet open={open} onClose={onClose} label={t('calendars.manager.filter.more')}>
      <Stack spacing={1.5} sx={{ px: 2, pb: 2, pt: 0.5 }}>
        <Typography variant="subtitle1" component="h2">
          {t('calendars.manager.filter.more')}
        </Typography>
        <Search value={filter.q} onChange={(q) => set({ q })} fullWidth />
        {row(
          t('calendars.manager.column.tag'),
          <FilterPick
            fullWidth
            label={t('calendars.manager.column.tag')}
            value={filter.tag}
            options={o.tags}
            onPick={(tag) => set({ tag })}
          />,
        )}
        {row(
          t('calendars.manager.column.list'),
          <FilterPick
            fullWidth
            label={t('calendars.manager.column.list')}
            value={filter.list}
            options={o.lists}
            onPick={(list) => set({ list })}
          />,
        )}
        {row(
          t('calendars.manager.column.date'),
          <FilterPick
            fullWidth
            label={t('calendars.manager.column.date')}
            value={presetOf(filter, today) ?? undefined}
            options={o.dates}
            onPick={(preset) =>
              set({ from: undefined, to: undefined, ...presetRange(preset ?? 'any', today) })
            }
          />,
        )}
        <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end', pt: 0.5 }}>
          <Button color="inherit" onClick={() => onChange({})}>
            {t('calendars.manager.filter.clear')}
          </Button>
          <Button variant="contained" onClick={onClose}>
            {t('calendars.manager.filter.done')}
          </Button>
        </Stack>
      </Stack>
    </BottomSheet>
  );
}

/** The filter without its empty parts. */
function clean(filter: FilterPatch): ManagerFilter {
  return Object.fromEntries(
    Object.entries(filter).filter(([, value]) => value !== undefined && value !== ''),
  ) as ManagerFilter;
}
