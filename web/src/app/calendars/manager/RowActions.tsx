import {
  Box,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Typography,
} from '@mui/material';
import { useState, type ReactNode } from 'react';
import type { ManagerItem } from '../../../ports/calendarManager.ts';
import {
  CloseIcon,
  CalendarEventIcon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  LinkIcon,
  OpenOutsideIcon,
  RefreshIcon,
  UnlinkIcon,
} from '../../icons/icons.tsx';
import { t } from '../../i18n/i18n.ts';
import { BottomSheet } from '../../layout/BottomSheet.tsx';
import { actionText, reasonText } from './managerText.ts';
import { rowActions, safeEventUrl, type RowAction } from './model.ts';

const ICONS: Record<RowAction, ReactNode> = {
  open_task: <CheckIcon fontSize="small" />,
  open_event: <OpenOutsideIcon fontSize="small" />,
  pair: <LinkIcon fontSize="small" />,
  retry: <RefreshIcon fontSize="small" />,
  unpair: <UnlinkIcon fontSize="small" />,
  leave_out: <EyeOffIcon fontSize="small" />,
  include: <EyeIcon fontSize="small" />,
  import: <CalendarEventIcon fontSize="small" />,
  skip: <CloseIcon fontSize="small" />,
};

/** Actions that only open something, so they stay on while another action is going. */
const OPENS: ReadonlySet<RowAction> = new Set(['open_task', 'open_event']);

/**
 * The event's page opens in a new tab with no way back to this one (`noopener`), and only for an
 * address that passes `safeEventUrl` (the server checked it too).
 */
function eventLink(item: ManagerItem) {
  const href = safeEventUrl(item.eventUrl);
  return href
    ? { component: 'a' as const, href, target: '_blank', rel: 'noopener noreferrer' }
    : {};
}

/** A row's actions as a menu by its ... button (desktop). */
export function RowMenu({
  item,
  anchor,
  busy,
  onClose,
  onAction,
}: {
  item: ManagerItem | null;
  anchor: HTMLElement | null;
  /** An action is going: the others wait (opening the task or event doesn't). */
  busy: boolean;
  onClose: () => void;
  onAction: (item: ManagerItem, action: RowAction) => void;
}) {
  const actions = item ? rowActions(item) : [];
  return (
    <Menu
      anchorEl={anchor}
      open={item !== null && anchor !== null}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
    >
      {item &&
        actions.map((action) => (
          <MenuItem
            key={action}
            disabled={busy && !OPENS.has(action)}
            {...(action === 'open_event' ? eventLink(item) : {})}
            onClick={() => {
              onClose();
              if (action !== 'open_event') onAction(item, action);
            }}
          >
            <ListItemIcon>{ICONS[action]}</ListItemIcon>
            <ListItemText>{actionText(action)}</ListItemText>
          </MenuItem>
        ))}
    </Menu>
  );
}

/** A row's actions in a sheet from the bottom (phone, mockup): its title, why, then the actions. */
export function RowSheet({
  item,
  busy,
  onClose,
  onAction,
  onSelect,
}: {
  item: ManagerItem | null;
  busy: boolean;
  onClose: () => void;
  onAction: (item: ManagerItem, action: RowAction) => void;
  /** Start choosing rows with this one (the touch-free way to a long press). */
  onSelect?: (item: ManagerItem) => void;
}) {
  // The row stays in the sheet while it slides away, so its words don't vanish mid-slide.
  const [last, setLast] = useState(item);
  if (item && item !== last) setLast(item);
  const shown = item ?? last;
  const actions = shown ? rowActions(shown) : [];
  const why = shown ? reasonText(shown) : null;
  return (
    <BottomSheet open={item !== null} onClose={onClose} {...(shown ? { label: shown.title } : {})}>
      {shown && (
        <Box sx={{ px: 2, pb: 2 }}>
          <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 500 }}>
            {shown.title}
          </Typography>
          {why && (
            <Typography
              variant="body2"
              sx={{ color: shown.state === 'attention' ? 'warning.main' : 'text.secondary' }}
            >
              {why}
            </Typography>
          )}
          <List dense disablePadding sx={{ mt: 1 }}>
            {actions.map((action) => (
              <ListItemButton
                key={action}
                disabled={busy && !OPENS.has(action)}
                {...(action === 'open_event' ? eventLink(shown) : {})}
                onClick={() => {
                  onClose();
                  if (action !== 'open_event') onAction(shown, action);
                }}
                sx={{ px: 0, minHeight: 44 }}
              >
                <ListItemIcon sx={{ minWidth: 36 }}>{ICONS[action]}</ListItemIcon>
                <ListItemText primary={actionText(action)} />
              </ListItemButton>
            ))}
            {onSelect && (
              <ListItemButton
                onClick={() => {
                  onClose();
                  onSelect(shown);
                }}
                sx={{ px: 0, minHeight: 44 }}
              >
                <ListItemIcon sx={{ minWidth: 36 }}>
                  <CheckIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary={t('calendars.manager.select.start')} />
              </ListItemButton>
            )}
          </List>
        </Box>
      )}
    </BottomSheet>
  );
}
