import { Box, ButtonBase, IconButton, Menu, MenuItem, Tooltip } from '@mui/material';
import { useEffect, useState } from 'react';
import { CloseIcon, HeartIcon } from '../icons/icons.tsx';
import { t } from '../i18n/i18n.ts';
import { usePlayBuild } from '../native/shell.ts';
import { useStoreState } from '../store/hooks.ts';
import { REMINDER_SHOWN_FOR } from './reminderNote.ts';
import { useReminderHidden, useSupporter } from './useSupporter.ts';

function shownFor(): string | null {
  try {
    return localStorage.getItem(REMINDER_SHOWN_FOR);
  } catch {
    return null;
  }
}

/**
 * The sidebar's one-line reminder (PL-112), like Immich's: only for people who aren't supporters
 * here, and hideable for 30 days or for good. It shows only once the server has said so, so a
 * failure or an older server shows nothing. Never in the Google Play build, which asks for no money.
 * Until the server answers at a start (and offline), it shows as it did at the last answer for this
 * workspace, so the sidebar doesn't move under it when the answer comes (QA, 0.18.0-rc.2).
 */
export function SupporterReminder({ onOpen }: { onOpen: () => void }) {
  const { status, supporter } = useSupporter();
  const { hidden, hide } = useReminderHidden();
  const play = usePlayBuild();
  const owner = useStoreState((state) => state.workspace?.owner ?? null);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const answered = status !== null;
  const wanted = answered ? !supporter : owner !== null && shownFor() === owner;
  useEffect(() => {
    if (!answered || !owner) return;
    try {
      if (supporter) localStorage.removeItem(REMINDER_SHOWN_FOR);
      else localStorage.setItem(REMINDER_SHOWN_FOR, owner);
    } catch {
      // A per-browser nicety: without storage, the reminder waits for the answer as before.
    }
  }, [answered, supporter, owner]);
  if (!wanted || hidden || play) return null;
  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        mx: 1.5,
        mb: 0.5,
        pl: 1,
        borderRadius: 1,
        color: 'text.secondary',
      }}
    >
      <ButtonBase
        onClick={onOpen}
        sx={{
          flexGrow: 1,
          justifyContent: 'flex-start',
          gap: 1,
          py: 0.5,
          borderRadius: 1,
          typography: 'body2',
          '&:hover': { color: 'text.primary' },
        }}
      >
        <HeartIcon sx={{ fontSize: 16 }} />
        {t('support.reminder')}
      </ButtonBase>
      <Tooltip title={t('support.reminder.hide')}>
        <IconButton
          size="small"
          aria-label={t('support.reminder.hide')}
          aria-haspopup="menu"
          onClick={(event) => setMenu(event.currentTarget)}
          sx={{ p: '4px', color: 'text.disabled', '&:hover': { color: 'text.secondary' } }}
        >
          <CloseIcon sx={{ fontSize: 14 }} />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={menu} open={menu !== null} onClose={() => setMenu(null)}>
        <MenuItem
          onClick={() => {
            setMenu(null);
            hide(false);
          }}
        >
          {t('support.reminder.hideMonth')}
        </MenuItem>
        <MenuItem
          onClick={() => {
            setMenu(null);
            hide(true);
          }}
        >
          {t('support.reminder.hideForGood')}
        </MenuItem>
      </Menu>
    </Box>
  );
}
