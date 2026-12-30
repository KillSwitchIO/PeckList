import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '../../adapters/memory-storage.ts';
import { FakeBackend } from '../../test/fakeTransport.ts';
import { fakeWebAuthn, noWebAuthn } from '../../test/fakeWebAuthn.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';
import { createSyncEngine } from '../sync/syncEngine.ts';

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  mockViewport('desktop');
});
afterEach(() => noWebAuthn());

async function settingsPage(backend: FakeBackend, username: string, path = '/settings/account') {
  const store = testStore();
  const transport = backend.device();
  transport.session = username;
  const sync = createSyncEngine({
    transport,
    workspace: store,
    storage: createMemoryStorage(),
    debounceMs: 60_000,
    intervalMs: 600_000,
  });
  await renderApp(path, store, sync);
}

async function settingsAs(backend: FakeBackend, username: string, path = '/settings/account') {
  await settingsPage(backend, username, path);
  return screen.findByRole('region', { name: 'Passkeys' });
}

const pixel = {
  id: 'cred-0',
  name: 'Pixel',
  createdAt: '2026-11-01T09:00:00Z',
  lastUsedAt: null,
  synced: true,
};

describe('settings: passkeys (PL-123)', () => {
  it('adds a passkey, names it, and renames and removes one', async () => {
    const backend = new FakeBackend();
    backend.passkeysOn = true;
    backend.addAccount('sam', 'a long enough password');
    const browser = fakeWebAuthn('cred-1');
    const section = await settingsAs(backend, 'sam');
    expect(within(section).getByText('No passkeys yet')).toBeInTheDocument();

    await userEvent.click(within(section).getByRole('button', { name: 'Add a passkey' }));
    expect(browser.create).toHaveBeenCalledOnce();
    const naming = await screen.findByRole('dialog', { name: 'Name this passkey' });
    await userEvent.clear(within(naming).getByLabelText('Name'));
    await userEvent.type(within(naming).getByLabelText('Name'), 'MacBook');
    await userEvent.click(within(naming).getByRole('button', { name: 'Save' }));
    expect(await within(section).findByText('MacBook')).toBeInTheDocument();
    expect(
      within(section).getByText('Passkey added. You can sign in with it from now on.'),
    ).toBeInTheDocument();
    expect(backend.passkeysOf('sam').map((each) => each.name)).toEqual(['MacBook']);

    await userEvent.click(within(section).getByRole('button', { name: 'Remove MacBook' }));
    expect(await within(section).findByText('No passkeys yet')).toBeInTheDocument();
  });

  it('does without the password once there is a passkey, and never removes the last way in', async () => {
    const backend = new FakeBackend();
    backend.passkeysOn = true;
    backend.addAccount('sam', 'a long enough password');
    backend.passkeys.set('cred-0', { username: 'sam', info: pixel });
    const section = await settingsAs(backend, 'sam');
    await userEvent.click(await within(section).findByRole('button', { name: 'Remove password' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove your password?' });
    await userEvent.type(within(dialog).getByLabelText(/Current password/), 'not it');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove password' }));
    expect(await within(dialog).findByText('That is not your password.')).toBeInTheDocument();
    await userEvent.clear(within(dialog).getByLabelText(/Current password/));
    await userEvent.type(
      within(dialog).getByLabelText(/Current password/),
      'a long enough password',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove password' }));
    await waitFor(() =>
      expect(within(section).queryByText('With a passkey you can do without it.')).toBeNull(),
    );
    expect(backend.accounts.get('sam')?.password).toBe('');

    await userEvent.click(within(section).getByRole('button', { name: 'Remove Pixel' }));
    expect(
      await within(section).findByText(
        'This is your only way to sign in. Link another account first.',
      ),
    ).toBeInTheDocument();
    expect(within(section).getByText('Pixel')).toBeInTheDocument();
  });

  it('removing the password on a locked account says when the lock ends', async () => {
    const backend = new FakeBackend();
    backend.passkeysOn = true;
    backend.addAccount('sam', 'a long enough password');
    backend.passkeys.set('cred-0', { username: 'sam', info: pixel });
    backend.lockedUntil = '2026-11-17T15:30:00Z';
    const section = await settingsAs(backend, 'sam');
    await userEvent.click(await within(section).findByRole('button', { name: 'Remove password' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove your password?' });
    await userEvent.type(
      within(dialog).getByLabelText(/Current password/),
      'a long enough password',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove password' }));
    expect(await within(dialog).findByText(/This account is locked until/)).toBeInTheDocument();
    expect(backend.accounts.get('sam')?.password).toBe('a long enough password');
  });

  it('has no section where none can be added, but keeps the ones already made', async () => {
    const backend = new FakeBackend();
    backend.passkeysOn = true;
    backend.addAccount('sam', 'a long enough password');
    noWebAuthn();
    await settingsPage(backend, 'sam');
    await screen.findByRole('region', { name: 'Email' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole('region', { name: 'Passkeys' })).toBeNull();
    cleanup();

    backend.passkeys.set('cred-0', { username: 'sam', info: pixel });
    const section = await settingsAs(backend, 'sam');
    expect(within(section).getByText('Pixel')).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: 'Add a passkey' })).toBeNull();
  });

  it('asks for the password again before adding one from a session left open', async () => {
    const backend = new FakeBackend();
    backend.passkeysOn = true;
    backend.addAccount('sam', 'correct horse battery');
    backend.recentForPasskeys = false;
    fakeWebAuthn();
    const section = await settingsAs(backend, 'sam');
    await userEvent.click(within(section).getByRole('button', { name: 'Add a passkey' }));

    const asking = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    await userEvent.type(within(asking).getByLabelText(/Current password/), 'not it');
    await userEvent.click(within(asking).getByRole('button', { name: 'Continue' }));
    expect(await within(asking).findByText('That is not your password.')).toBeInTheDocument();
    expect(backend.passkeysOf('sam')).toEqual([]);

    await userEvent.clear(within(asking).getByLabelText(/Current password/));
    await userEvent.type(
      within(asking).getByLabelText(/Current password/),
      'correct horse battery',
    );
    await userEvent.click(within(asking).getByRole('button', { name: 'Continue' }));
    // Confirmed: the passkey is made without another click.
    await screen.findByRole('dialog', { name: 'Name this passkey' });
    expect(backend.passkeysOf('sam')).toHaveLength(1);
  });

  it('an account without a password is told to sign in again first', async () => {
    const backend = new FakeBackend();
    backend.passkeysOn = true;
    backend.addAccount('sam', '');
    backend.passkeys.set(pixel.id, { username: 'sam', info: pixel });
    backend.recentForPasskeys = false;
    fakeWebAuthn();
    const section = await settingsAs(backend, 'sam');
    await userEvent.click(within(section).getByRole('button', { name: 'Add a passkey' }));
    expect(await within(section).findByText(/sign out and in again first/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(backend.passkeysOf('sam')).toHaveLength(1);
  });

  it('says why there are none to add on a plain http address', async () => {
    const backend = new FakeBackend();
    backend.passkeysOn = true;
    backend.passkeysWhy = 'insecure';
    backend.addAccount('sam', 'correct horse battery');
    fakeWebAuthn();
    const section = await settingsAs(backend, 'sam');
    expect(within(section).getByText(/Passkeys need a secure address/)).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: 'Add a passkey' })).toBeNull();
  });

  it('says a passkey from the app was added when it comes back', async () => {
    const backend = new FakeBackend();
    backend.passkeysOn = true;
    backend.addAccount('sam', 'a long enough password');
    backend.passkeys.set('cred-0', { username: 'sam', info: pixel });
    const section = await settingsAs(backend, 'sam', '/settings?link=passkey_added');
    expect(
      within(section).getByText('Passkey added. You can sign in with it from now on.'),
    ).toBeInTheDocument();
  });
});
