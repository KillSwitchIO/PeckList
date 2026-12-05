import { Box, Button, IconButton, Link, Menu, MenuItem, Paper, Typography } from '@mui/material';
import { useState } from 'react';
import type { MassActionName } from '../../../ports/calendarManager.ts';
import { t, type MessageKey } from '../../i18n/i18n.ts';
import { CloseIcon, MoreIcon } from '../../icons/icons.tsx';

type BulkAction = Exclude<MassActionName, 'add'>;

interface BulkProps {
  /** How many rows are chosen. */
  count: number;
  /** How many rows the filter matches, for "Select all N". */
  matching: number;
  /** Every row the filter matches is chosen. */
  all: boolean;
  /** Whether an action applies to anything chosen. */
  applies: (action: BulkAction) => boolean;
  busy: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onAction: (action: BulkAction) => void;
}

const name = (action: BulkAction, short = false) =>
  t(
    short && action === 'remove'
      ? 'calendars.manager.mass.removeShort'
      : (`calendars.manager.mass.${action}` as MessageKey),
  );

/** The rest of the actions, folded behind "More". */
function MoreMenu({
  actions,
  applies,
  busy,
  onAction,
  variant,
}: Pick<BulkProps, 'applies' | 'busy' | 'onAction'> & {
  actions: readonly BulkAction[];
  variant: 'desktop' | 'phone';
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button
        size="small"
        color="inherit"
        aria-haspopup="menu"
        disabled={busy}
        onClick={(click) => setAnchor(click.currentTarget)}
        {...(variant === 'desktop' ? { endIcon: <MoreIcon fontSize="small" /> } : {})}
        sx={variant === 'phone' ? phoneButton : { flexShrink: 0 }}
      >
        {t('calendars.manager.bulk.more')}
      </Button>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {actions.map((action) => (
          <MenuItem
            key={action}
            disabled={!applies(action)}
            onClick={() => {
              setAnchor(null);
              onAction(action);
            }}
          >
            {name(action)}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

/** "Select all N for this filter", or that all N are chosen. */
function AllLine({ count, matching, all, onSelectAll }: BulkProps) {
  if (all)
    return (
      <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
        {t('calendars.manager.select.allChosen', { count: matching })}
      </Typography>
    );
  if (matching <= count) return null;
  return (
    <Link
      component="button"
      type="button"
      variant="body2"
      underline="hover"
      onClick={onSelectAll}
      sx={{ flexShrink: 0 }}
    >
      {t('calendars.manager.select.all', { count: matching })}
    </Link>
  );
}

const DESKTOP_SHOWN: readonly BulkAction[] = ['retag', 'remove', 'leave_out', 'move'];
const DESKTOP_MORE: readonly BulkAction[] = ['complete', 'hide'];

/**
 * The desktop bulk bar (mockup): it takes the filter bar's place under the header while rows are
 * chosen, with the count, Select all, the actions (Delete in red, set apart) and Clear.
 */
export function BulkBar(props: BulkProps) {
  const { count, applies, busy, onClear, onAction } = props;
  return (
    <Box
      role="toolbar"
      aria-label={t('calendars.manager.bulk.label')}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        px: 1.5,
        minHeight: 44,
        borderRadius: 1,
        bgcolor: 'action.selected',
        overflowX: 'auto',
      }}
    >
      <Typography variant="body2" sx={{ fontWeight: 500, flexShrink: 0 }}>
        {t('calendars.manager.select.count', { count })}
      </Typography>
      <AllLine {...props} />
      <Box sx={{ flexGrow: 1 }} />
      {DESKTOP_SHOWN.map((action) => (
        <Button
          key={action}
          size="small"
          color="inherit"
          disabled={busy || !applies(action)}
          onClick={() => onAction(action)}
          sx={{ flexShrink: 0 }}
        >
          {name(action)}
        </Button>
      ))}
      <MoreMenu
        actions={DESKTOP_MORE}
        applies={applies}
        busy={busy}
        onAction={onAction}
        variant="desktop"
      />
      <Button
        size="small"
        color="error"
        disabled={busy || !applies('delete')}
        onClick={() => onAction('delete')}
        sx={{ flexShrink: 0 }}
      >
        {name('delete')}
      </Button>
      <IconButton size="small" aria-label={t('calendars.manager.select.clear')} onClick={onClear}>
        <CloseIcon fontSize="small" />
      </IconButton>
    </Box>
  );
}

const phoneButton = {
  flex: '1 1 0',
  minWidth: 0,
  px: 0.5,
  fontSize: '0.8125rem',
  whiteSpace: 'nowrap',
} as const;

const PHONE_SHOWN: readonly BulkAction[] = ['retag', 'remove', 'leave_out'];
const PHONE_MORE: readonly BulkAction[] = ['move', 'complete', 'hide'];

/**
 * The phone's actions on chosen rows (mockup): a bar at the foot of the screen with Retag, Remove,
 * Leave out, Delete, and More for the rest. The count, Select all and Close are in the header.
 */
export function PhoneBulkBar({
  applies,
  busy,
  onAction,
}: Pick<BulkProps, 'applies' | 'busy' | 'onAction'>) {
  return (
    <Paper
      square
      elevation={0}
      role="toolbar"
      aria-label={t('calendars.manager.bulk.label')}
      sx={{
        position: 'sticky',
        bottom: 0,
        zIndex: 2,
        display: 'flex',
        gap: 0.5,
        px: 1,
        py: 0.75,
        borderTop: 1,
        borderColor: 'divider',
        pb: 'calc(6px + env(safe-area-inset-bottom))',
      }}
    >
      {PHONE_SHOWN.map((action) => (
        <Button
          key={action}
          size="small"
          color="inherit"
          disabled={busy || !applies(action)}
          onClick={() => onAction(action)}
          sx={phoneButton}
        >
          {name(action, true)}
        </Button>
      ))}
      <Button
        size="small"
        color="error"
        disabled={busy || !applies('delete')}
        onClick={() => onAction('delete')}
        sx={phoneButton}
      >
        {name('delete')}
      </Button>
      <MoreMenu
        actions={PHONE_MORE}
        applies={applies}
        busy={busy}
        onAction={onAction}
        variant="phone"
      />
    </Paper>
  );
}
