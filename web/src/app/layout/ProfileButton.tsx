import BarChartRounded from '@mui/icons-material/BarChartRounded';
import KeyRounded from '@mui/icons-material/KeyRounded';
import KeyboardRounded from '@mui/icons-material/KeyboardRounded';
import NotificationsNoneRounded from '@mui/icons-material/NotificationsNoneRounded';
import LogoutRounded from '@mui/icons-material/LogoutRounded';
import SettingsRounded from '@mui/icons-material/SettingsRounded';
import {
  Badge,
  Box,
  Divider,
  IconButton,
  Link,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useAdminApi } from '../admin/useAdmin.ts';
import { useNotifications } from '../notifications/notificationsContext.ts';
import { Avatar } from '../friends/Avatar.tsx';
import { t } from '../i18n/i18n.ts';
import { AccountIcon, PeopleIcon, ShieldIcon } from '../icons/icons.tsx';
import { useShellInfo } from '../native/shell.ts';
import { useStoreState } from '../store/hooks.ts';
import { ConfirmDialog } from '../lists/ListDialog.tsx';
import { ChangePasswordDialog } from '../sync/SyncButton.tsx';
import { leaveFor, rememberProvider } from '../sync/signInWith.ts';
import { useStartingAccount } from '../sync/startingAccount.ts';
import { useSyncState } from '../sync/syncContext.ts';
import { APP_VERSION_LABEL, CHANGELOG_URL } from './appVersion.ts';
import { StatusMark } from './VersionStatus.tsx';
import { useAppStatus, usePageStatus } from './versionChecks.ts';

const NO_COLOR = '#B8BCC4';

/** The provider's name for "Signed in with ...", from the sign-in options. */
function useProviderName(provider: string | null | undefined): string | null {
  const transport = useSyncState((state) => state.transport);
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (!provider || !transport.signInOptions) return;
    let live = true;
    transport.signInOptions('/').then(
      (options) => {
        if (live)
          setName(
            options.providers.find((each) => each.name === provider)?.displayName ?? provider,
          );
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [provider, transport]);
  return provider ? (name ?? provider) : null;
}

/**
 * The profile picture in the top right (spec: PL-086), and its menu: everything about the person
 * (settings, admin, stats, friends and groups, shortcuts, password, log out). The picture is their
 * initials on their color, with the identity provider's icon when they signed in through one.
 */
export function ProfileButton({ onShortcuts }: { onShortcuts: () => void }) {
  const account = useSyncState((state) => state.account);
  const signOut = useSyncState((state) => state.signOut);
  const admin = useAdminApi();
  const navigate = useNavigate();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [changing, setChanging] = useState(false);
  // Changes the server has not taken yet: signing out would lose them, so ask first.
  const [unsynced, setUnsynced] = useState<number | null>(null);
  const logOut = (discard = false) =>
    void signOut({ discard }).then((outcome) => {
      if (outcome.kind === 'unsynced') setUnsynced(outcome.count);
      else if (outcome.redirect) leaveFor(outcome.redirect);
    });
  const theme = useTheme();
  // Phones have no keyboard to take shortcuts.
  const phone = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const local = account?.authMode === 'local';
  const signedIn = useStoreState((state) =>
    account ? state.workspace?.entities.users.find((user) => user.id === account.id) : undefined,
  );
  // Before the server says who this is, the workspace's own account: no grey picture at the start.
  const starting = useStartingAccount();
  const me = signedIn ?? starting;
  const providerName = useProviderName(local ? account.provider : null);
  const name = me?.displayName || (local ? account.username : '');
  const badge = local ? account.providerIcon : null;
  // In the Android app: its own version as well, since the web app may be the server's (R-FB-77).
  const shellVersion = useShellInfo().info?.version ?? null;
  // A check or a ! beside each: the page against its server, the app against what it needs (R-FB-147).
  const pageStatus = usePageStatus(__APP_VERSION__);
  const appStatus = useAppStatus();

  const picture = (size: number) =>
    name ? (
      <Avatar
        name={name}
        color={me?.avatarColor ?? NO_COLOR}
        photo={me?.photo}
        size={size}
        badge={badge}
      />
    ) : (
      <Box
        sx={{
          width: size,
          height: size,
          borderRadius: '50%',
          bgcolor: 'action.selected',
          display: 'grid',
          placeItems: 'center',
          color: 'text.secondary',
        }}
      >
        <AccountIcon fontSize="small" />
      </Box>
    );

  const close = () => setAnchor(null);
  const item = (label: string, icon: ReactNode, run: () => void) => (
    <MenuItem
      onClick={() => {
        close();
        run();
      }}
    >
      <ListItemIcon>{icon}</ListItemIcon>
      <ListItemText>{label}</ListItemText>
    </MenuItem>
  );

  const { unread } = useNotifications();
  const named = name ? t('profile.menuFor', { name }) : t('profile.menu');
  const label = unread > 0 ? t('profile.menuUnread', { menu: named, count: unread }) : named;
  return (
    <>
      <Tooltip title={label}>
        <IconButton
          aria-label={label}
          aria-haspopup="menu"
          onClick={(event) => setAnchor(event.currentTarget)}
          sx={{ p: 0.5 }}
        >
          {/* Unread notifications: a dot on the picture. */}
          <Badge
            color="error"
            variant="dot"
            invisible={unread === 0}
            overlap="circular"
            sx={{ '& .MuiBadge-dot': { width: 10, height: 10, borderRadius: '50%' } }}
          >
            {picture(32)}
          </Badge>
        </IconButton>
      </Tooltip>
      <Menu
        anchorEl={anchor}
        open={anchor !== null}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { sx: { minWidth: 240, maxWidth: 320 } } }}
      >
        {name && (
          <Box sx={{ px: 2, py: 1, display: 'flex', gap: 1.5, alignItems: 'center' }}>
            {picture(40)}
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
                {name}
              </Typography>
              {local && (
                <Typography variant="caption" color="text.secondary" component="div" noWrap>
                  {providerName
                    ? t('profile.withProvider', {
                        username: account.username,
                        provider: providerName,
                      })
                    : `@${account.username}`}
                </Typography>
              )}
            </Box>
          </Box>
        )}
        {name && <Divider />}
        <MenuItem
          onClick={() => {
            close();
            void navigate('/notifications');
          }}
        >
          <ListItemIcon>
            <NotificationsNoneRounded fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t('notifications.title')}</ListItemText>
          {unread > 0 && (
            <Typography variant="body2" sx={{ color: 'error.main', fontWeight: 600, ml: 2 }}>
              {unread}
            </Typography>
          )}
        </MenuItem>
        {item(
          t('nav.settings'),
          <SettingsRounded fontSize="small" />,
          () => void navigate('/settings'),
        )}
        {admin &&
          item(t('nav.admin'), <ShieldIcon fontSize="small" />, () => void navigate('/admin'))}
        {local &&
          item(
            t('profile.stats'),
            <BarChartRounded fontSize="small" />,
            () => void navigate('/stats'),
          )}
        {local &&
          item(
            t('profile.friends'),
            <PeopleIcon fontSize="small" />,
            () => void navigate('/friends'),
          )}
        {!phone && item(t('profile.shortcuts'), <KeyboardRounded fontSize="small" />, onShortcuts)}
        {local && <Divider />}
        {local &&
          account?.localLogin !== false &&
          item(t('sync.changePassword'), <KeyRounded fontSize="small" />, () => setChanging(true))}
        {local &&
          item(t('profile.logOut'), <LogoutRounded fontSize="small" />, () => {
            // Signing out on purpose: the sign-in page waits instead of going back to a provider.
            rememberProvider(null);
            logOut();
          })}
        <Divider />
        {/* Which version this is, at the bottom (R-FB-77): phones have no sidebar to show it. */}
        <Box sx={{ px: 2, pt: 0.5, pb: 0.25 }}>
          <Box sx={{ display: 'flex', alignItems: 'center' }}>
            <Link
              href={CHANGELOG_URL}
              target="_blank"
              rel="noreferrer"
              variant="caption"
              color="text.secondary"
              underline="hover"
              aria-label={t('app.versionLink', { version: APP_VERSION_LABEL })}
            >
              {t('profile.webVersion', { version: APP_VERSION_LABEL })}
            </Link>
            {pageStatus && (
              <StatusMark
                {...pageStatus}
                {...(pageStatus.ok
                  ? {}
                  : {
                      action: { label: t('version.reload'), run: () => window.location.reload() },
                    })}
              />
            )}
          </Box>
          {shellVersion && (
            <Box sx={{ display: 'flex', alignItems: 'center' }}>
              <Typography variant="caption" color="text.secondary" component="div">
                {t('profile.appVersion', { version: shellVersion })}
              </Typography>
              {appStatus && <StatusMark {...appStatus} />}
            </Box>
          )}
        </Box>
      </Menu>
      {changing && <ChangePasswordDialog onClose={() => setChanging(false)} />}
      <ConfirmDialog
        open={unsynced !== null}
        message={t('profile.logOutUnsynced', { count: unsynced ?? 0 })}
        confirmLabel={t('profile.logOutAnyway')}
        onClose={() => setUnsynced(null)}
        onConfirm={() => {
          setUnsynced(null);
          logOut(true);
        }}
      />
    </>
  );
}
