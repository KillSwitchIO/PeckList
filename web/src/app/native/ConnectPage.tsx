import { Alert, Box, Button, TextField, Typography } from '@mui/material';
import { useState, type FormEvent } from 'react';
import type { ServerProblem } from '../../ports/nativeShell.ts';
import { t } from '../i18n/i18n.ts';
import { CenteredCard } from '../layout/CenteredCard.tsx';
import { serializeWorkspace } from '../../core/workspace.ts';
import { useWorkspaceStore } from '../store/hooks.ts';
import { hasOwnData } from '../sync/syncEngine.ts';
import { CARRY_API, hostOf, rememberStandalone, useShellInfo } from './shell.ts';
import type { ConnectTrust } from '../../ports/nativeShell.ts';

type Step =
  | { kind: 'typing' }
  | { kind: 'checking' }
  | { kind: 'problem'; problem: ServerProblem }
  /** Found at another address than the one typed (a redirect): show it before going (audit E3). */
  | { kind: 'moved'; url: string }
  /** Found, but on plain http: say what that means before going there. */
  | { kind: 'plain-http'; url: string }
  /** Trusted only through an authority installed on this phone: say so first (audit A2). */
  | { kind: 'installed-ca'; url: string }
  /** Behind a sign-in page (Pangolin, Cloudflare Access...): passed once connected. */
  | { kind: 'gated'; url: string }
  /** On the local network, which Android 17 keeps the app from until the person allows it. */
  | { kind: 'local-network' }
  | { kind: 'connecting'; url: string };

/**
 * The Android app's way onto a server (ADR-0017): type its address, the app checks it really is a
 * PeckList server, then restarts on it. Shown on first start, from Settings > Server and from the
 * sign-in page. `onBack` leaves without connecting (after "Use on this device only", that choice
 * is remembered first).
 */
export function ConnectPage({ onBack }: { onBack: () => void }) {
  const { shell, info } = useShellInfo();
  const store = useWorkspaceStore();
  const [address, setAddress] = useState('');
  const [step, setStep] = useState<Step>({ kind: 'typing' });
  const onServer = info?.server != null;

  const go = async (url: string, trust: ConnectTrust = {}) => {
    setStep({ kind: 'connecting', url });
    // Tasks made on this phone without a server go along; the server's app asks about them after
    // signing in (PL-070). They also stay here, for "this device only" later.
    const workspace = store.getState().workspace;
    if (
      shell &&
      info?.server === null &&
      info.api >= CARRY_API &&
      workspace &&
      hasOwnData(workspace)
    )
      await shell.carry(serializeWorkspace(workspace), url).catch(() => undefined);
    // The shell's own dialog said no (api 8): back to the address.
    await shell?.connect(url, trust).catch(() => setStep({ kind: 'typing' }));
  };

  /** On to an address the check found: plain http is said first. */
  const onTo = async (url: string) => {
    if (url.startsWith('http://')) setStep({ kind: 'plain-http', url });
    else await go(url);
  };

  const check = async () => {
    if (!shell || address.trim() === '') return;
    setStep({ kind: 'checking' });
    const answer = await shell.checkServer(address);
    if (!answer.ok && answer.problem === 'local-network') setStep({ kind: 'local-network' });
    else if (!answer.ok && answer.problem === 'gated' && answer.url)
      setStep({ kind: 'gated', url: answer.url });
    else if (!answer.ok && answer.problem === 'installed-ca' && answer.url)
      setStep({ kind: 'installed-ca', url: answer.url });
    else if (!answer.ok) setStep({ kind: 'problem', problem: answer.problem });
    else if (hostOf(answer.url) !== hostOf(address)) setStep({ kind: 'moved', url: answer.url });
    else await onTo(answer.url);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void check();
  };

  /** Android asks again, or its settings open; once it is allowed, the address is checked again. */
  const allowLocalNetwork = async () => {
    if (await shell?.allowLocalNetwork?.()) await check();
  };

  const busy = step.kind === 'checking' || step.kind === 'connecting';
  return (
    <CenteredCard title={t('connect.title')} subtitle={t('connect.subtitle')}>
      <Box component="form" onSubmit={submit} noValidate>
        <TextField
          fullWidth
          autoFocus
          label={t('connect.address')}
          placeholder="pecklist.example.com"
          value={address}
          disabled={busy}
          onChange={(event) => {
            setAddress(event.target.value);
            if (step.kind !== 'typing') setStep({ kind: 'typing' });
          }}
          slotProps={{
            htmlInput: {
              inputMode: 'url',
              autoCapitalize: 'none',
              autoCorrect: 'off',
              spellCheck: false,
            },
          }}
        />
        {step.kind === 'problem' && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {t(`connect.problem.${step.problem}`)}
          </Alert>
        )}
        {step.kind === 'local-network' && (
          <Alert
            severity="warning"
            sx={{ mt: 2 }}
            action={
              <Button color="inherit" size="small" onClick={() => void allowLocalNetwork()}>
                {t('connect.allowAccess')}
              </Button>
            }
          >
            {t('connect.problem.local-network')}
          </Alert>
        )}
        {step.kind === 'gated' && (
          <Alert
            severity="info"
            sx={{ mt: 2 }}
            action={
              <Button color="inherit" size="small" onClick={() => void go(step.url)}>
                {t('connect.continue')}
              </Button>
            }
          >
            {t('connect.gated')}
          </Alert>
        )}
        {step.kind === 'moved' && (
          <Alert
            severity="info"
            sx={{ mt: 2 }}
            action={
              <Button color="inherit" size="small" onClick={() => void onTo(step.url)}>
                {t('connect.continue')}
              </Button>
            }
          >
            {t('connect.moved', { url: step.url })}
          </Alert>
        )}
        {step.kind === 'plain-http' && (
          <Alert
            severity="warning"
            sx={{ mt: 2 }}
            action={
              <Button
                color="inherit"
                size="small"
                onClick={() => void go(step.url, { plainHttp: true })}
              >
                {t('connect.anyway')}
              </Button>
            }
          >
            {t('connect.plainHttp')}
          </Alert>
        )}
        {step.kind === 'installed-ca' && (
          <Alert
            severity="warning"
            sx={{ mt: 2 }}
            action={
              <Button
                color="inherit"
                size="small"
                onClick={() => void go(step.url, { installedCa: true })}
              >
                {t('connect.trustIt')}
              </Button>
            }
          >
            {t('connect.installedCa', { url: step.url })}
          </Alert>
        )}
        <Button
          type="submit"
          fullWidth
          variant="contained"
          disableElevation
          disabled={
            busy ||
            address.trim() === '' ||
            step.kind === 'moved' ||
            step.kind === 'plain-http' ||
            step.kind === 'installed-ca' ||
            step.kind === 'gated'
          }
          sx={{ mt: 2 }}
        >
          {step.kind === 'checking'
            ? t('connect.checking')
            : step.kind === 'connecting'
              ? t('connect.connecting')
              : t('connect.connect')}
        </Button>
      </Box>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 2 }}>
        {t('connect.dataStays')}
      </Typography>
      <Button
        fullWidth
        disabled={busy}
        sx={{ mt: 1 }}
        onClick={() => {
          if (onServer) {
            void shell?.disconnect();
            return;
          }
          rememberStandalone();
          onBack();
        }}
      >
        {t('connect.deviceOnly')}
      </Button>
      {onServer && (
        <Button fullWidth disabled={busy} onClick={onBack}>
          {t('common.cancel')}
        </Button>
      )}
    </CenteredCard>
  );
}
