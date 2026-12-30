import type { UserStats } from '../ports/stats.ts';
import type {
  Account,
  AccountDeleteOutcome,
  AccountDeletion,
  StartOverInfo,
  StartOverOutcome,
  AccountEmail,
  PasskeyCeremony,
  PasskeyInfo,
  PasskeyList,
  ChangeEvent,
  ProfilePreview,
  ServerNotification,
  HistoryEntry,
  LoginOutcome,
  PasswordOutcome,
  ResetOutcome,
  ServerInfo,
  UpdateInfo,
  ApiKeyInfo,
  CliSignInProblem,
  CliSignInRequest,
  FriendLinkState,
  SignInMethods,
  SignUpOutcome,
  SupporterRefusal,
  SupporterStatus,
  SyncRequest,
  SyncResponse,
  SyncTransport,
  TelemetryStatus,
} from '../ports/sync.ts';
import type { Snooze } from '../core/reminders.ts';
import { SyncFailure, TooManyRequests } from '../ports/sync.ts';
import { messageOf } from '../core/errors.ts';
import { createHttpAdmin } from './http-admin.ts';
import { createHttpCalendars } from './http-calendars.ts';
import { supporterRefusal } from './supporter.ts';

interface ErrorBody {
  error?: string;
  message?: string;
  until?: string;
  serverSchemaVersion?: number;
}

/**
 * How long a request may go unanswered before it counts as offline. A request that dies while the
 * page is paused (the Android app in the background) would otherwise hang forever and, with it,
 * every sync after it (the drill of 2026-10-29). Files get longer: an upload on a slow link.
 */
export const REQUEST_TIMEOUT_MS = 30_000;
export const FILE_TIMEOUT_MS = 5 * 60_000;

/**
 * The server on the same origin, over fetch with the session cookie. Same origin keeps the cookie
 * first-party (the BFF pattern in ADR-0006); `base` is only for tests and a dev proxy.
 */
export function createHttpSync(
  base = '',
  fetcher: typeof fetch = (...args) => fetch(...args),
  /** This device (tab), sent with each sync so the server's change events can name it. */
  device: string | null = null,
): SyncTransport {
  /** A request with the session cookie and this device's name; no answer at all reads as offline. */
  const send = async (
    path: string,
    init: RequestInit & { headers: Record<string, string> },
    timeoutMs = REQUEST_TIMEOUT_MS,
  ) => {
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), timeoutMs);
    try {
      return await fetcher(`${base}${path}`, {
        ...init,
        credentials: 'same-origin',
        signal: control.signal,
        headers: { ...init.headers, ...(device ? { 'X-PeckList-Device': device } : {}) },
      });
    } catch (error) {
      throw new SyncFailure(
        'offline',
        control.signal.aborted ? `no answer in ${timeoutMs / 1000} s` : messageOf(error),
      );
    } finally {
      clearTimeout(timer);
    }
  };
  /**
   * A JSON request (or a plain GET). `keepalive` lets one sent as the page goes away still arrive
   * (a calendar event's hide flushed on pagehide).
   */
  const call = (path: string, init?: { method?: string; body?: unknown; keepalive?: boolean }) =>
    send(path, {
      method: init?.method ?? 'GET',
      headers: init?.body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: init?.body === undefined ? null : JSON.stringify(init.body),
      ...(init?.keepalive ? { keepalive: true } : {}),
    });
  /** A file's own request: raw bytes, not JSON. */
  const fileCall = (sha256: string, method: string, body?: Blob) =>
    send(
      `/api/attachments/${encodeURIComponent(sha256)}`,
      {
        method,
        headers: body ? { 'Content-Type': 'application/octet-stream' } : {},
        body: body ?? null,
      },
      FILE_TIMEOUT_MS,
    );
  const errorOf = async (response: Response): Promise<ErrorBody> => {
    try {
      return (await response.json()) as ErrorBody;
    } catch {
      return {};
    }
  };
  /** Turn a failed response into the failure the app acts on. */
  const fail = async (response: Response): Promise<never> => {
    const body = await errorOf(response);
    if (response.status === 401) throw new SyncFailure('signed-out', 'not signed in');
    if (response.status === 403 && body.error === 'password_change_required') {
      throw new SyncFailure('password-change', 'the password must be changed first');
    }
    if (response.status === 409 && body.error === 'schema_mismatch') {
      throw new SyncFailure('schema', body.message ?? 'schema mismatch', body.serverSchemaVersion);
    }
    if (response.status === 400) throw new SyncFailure('rejected', body.message ?? 'rejected');
    // A proxy or gateway that cannot reach the server reads as being offline.
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      throw new SyncFailure('offline', `server unavailable (${response.status})`);
    }
    throw new SyncFailure('server', body.message ?? `server error ${response.status}`);
  };

  /** A 429: Retry-After in seconds, or as a date (RFC 9110), when the server sends it. */
  const tooMany = (response: Response): TooManyRequests => {
    const said = response.headers.get('Retry-After');
    if (said === null) return new TooManyRequests(null);
    const seconds = /^\d+$/.test(said.trim())
      ? Number(said)
      : (Date.parse(said) - Date.now()) / 1000;
    return new TooManyRequests(Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : null);
  };

  const providerIcon = (name: string) => `${base}/auth/providers/${encodeURIComponent(name)}/icon`;

  return {
    async info() {
      const response = await call('/api/info');
      if (response.status === 404) return null;
      if (!response.ok) return fail(response);
      // A static host may answer every path with the app's index.html.
      if (!response.headers.get('content-type')?.includes('json')) return null;
      const info = (await response.json()) as ServerInfo;
      // punchlist: a server from before the rename (PL-127).
      return info.name === 'pecklist' || info.name === 'punchlist' ? info : null;
    },

    files: {
      async has(sha256) {
        const response = await fileCall(sha256, 'HEAD');
        if (response.status === 404) return false;
        if (!response.ok) return fail(response);
        return true;
      },
      async upload(sha256, file) {
        const response = await fileCall(sha256, 'PUT', file);
        if (response.ok) return 'stored';
        if (response.status === 413) return 'too-large';
        if (response.status === 429) return 'later';
        if (response.status === 400 || response.status === 403) return 'refused';
        return fail(response);
      },
      async download(sha256) {
        const response = await fileCall(sha256, 'GET');
        if (response.status === 404) return null;
        if (!response.ok) return fail(response);
        return response.blob();
      },
    },

    async me() {
      const response = await call('/auth/me');
      if (response.status === 401) return null;
      if (!response.ok) return fail(response);
      const account = (await response.json()) as Account;
      return account.provider
        ? { ...account, providerIcon: providerIcon(account.provider) }
        : account;
    },

    async signInOptions(returnUrl, invite) {
      const response = await call('/auth/providers');
      // Servers from before OIDC (a 404, or the app's index.html): passwords only.
      if (response.status === 404 || !response.headers.get('content-type')?.includes('json')) {
        return { providers: [], localLogin: true };
      }
      if (!response.ok) return fail(response);
      const options = (await response.json()) as {
        providers: { name: string; displayName: string; icon?: string; preset?: string | null }[];
        localLogin: boolean;
        registration?: 'open' | 'invite' | 'closed';
        passwordReset?: boolean;
        passkeys?: boolean;
      };
      const withInvite = invite ? `&invite=${encodeURIComponent(invite)}` : '';
      return {
        localLogin: options.localLogin,
        registration: options.registration ?? 'closed',
        passwordReset: options.passwordReset ?? false,
        passkeys: options.passkeys ?? false,
        providers: options.providers.map((provider) => ({
          ...provider,
          ...(provider.icon ? { icon: `${base}${provider.icon}` } : {}),
          url: `${base}/auth/oidc/${encodeURIComponent(provider.name)}/login?returnUrl=${encodeURIComponent(returnUrl)}${withInvite}`,
        })),
      };
    },

    async login(username, password): Promise<LoginOutcome> {
      const response = await call('/auth/login', { method: 'POST', body: { username, password } });
      if (response.ok) return { kind: 'ok', account: (await response.json()) as Account };
      if (response.status === 401) return { kind: 'invalid' };
      if (response.status === 423)
        return { kind: 'locked', until: (await errorOf(response)).until ?? '' };
      if (response.status === 429) return { kind: 'too-many' };
      if (
        response.status === 403 &&
        (await errorOf(response.clone())).error === 'local_login_disabled'
      ) {
        return { kind: 'disabled' };
      }
      return fail(response);
    },

    async signUp(username, password, invite): Promise<SignUpOutcome> {
      const response = await call('/auth/signup', {
        method: 'POST',
        body: { username, password, invite: invite ?? null },
      });
      if (response.ok) return { kind: 'ok', account: (await response.json()) as Account };
      const { error } = await errorOf(response);
      if (response.status === 429) {
        return { kind: error === 'signup_limited' ? 'signup-limited' : 'too-many' };
      }
      // local_login_hidden is the name servers before 0.2.1 answer with.
      switch (error) {
        case 'username_taken':
          return { kind: 'username-taken' };
        case 'invalid_username':
          return { kind: 'invalid-username' };
        case 'too_short':
          return { kind: 'too-short' };
        case 'too_long':
          return { kind: 'too-long' };
        case 'invite_invalid':
          return { kind: 'invite-invalid' };
        case 'registration_closed':
        case 'invite_required':
        case 'local_login_disabled':
        case 'local_login_hidden':
          return { kind: 'closed' };
        default:
          // Servers from before sign-up answer 404 (or the app's index.html for the POST).
          if (response.status === 404 || response.status === 405) return { kind: 'closed' };
          return fail(response);
      }
    },

    async checkInvite(token) {
      const response = await call(`/auth/invites/${encodeURIComponent(token)}`);
      if (response.status === 404) return null;
      if (!response.ok) return fail(response);
      if (!response.headers.get('content-type')?.includes('json')) return null;
      return (await response.json()) as { expires: string };
    },

    async forgotPassword(login) {
      const response = await call('/auth/forgot', { method: 'POST', body: { login } });
      if (response.status === 202) return 'sent';
      if (response.status === 429) return 'too-many';
      if (response.status === 404) return 'unavailable';
      return fail(response);
    },

    async checkResetLink(token) {
      const response = await call(`/auth/reset/${encodeURIComponent(token)}`);
      if (response.status === 404) return null;
      if (!response.ok) return fail(response);
      if (!response.headers.get('content-type')?.includes('json')) return null;
      return ((await response.json()) as { username: string }).username;
    },

    async resetPassword(token, password): Promise<ResetOutcome> {
      const response = await call('/auth/reset', { method: 'POST', body: { token, password } });
      if (response.ok) {
        return { kind: 'ok', username: ((await response.json()) as { username: string }).username };
      }
      if (response.status === 404) return { kind: 'expired' };
      if (response.status === 429) return { kind: 'too-many' };
      if (response.status === 400) {
        const { error } = await errorOf(response);
        if (error === 'too_short') return { kind: 'too-short' };
        if (error === 'too_long') return { kind: 'too-long' };
        return { kind: 'demo' };
      }
      return fail(response);
    },

    async passkeySignInOptions() {
      const response = await call('/auth/passkey/sign-in/options', { method: 'POST', body: {} });
      if (response.status === 404) return null;
      if (!response.ok) return fail(response);
      return (await response.json()) as PasskeyCeremony;
    },

    async passkeySignIn(ceremony, credential): Promise<LoginOutcome> {
      const response = await call('/auth/passkey/sign-in', {
        method: 'POST',
        body: { ceremony, credential },
      });
      if (response.ok) return { kind: 'ok', account: (await response.json()) as Account };
      if (response.status === 401) return { kind: 'invalid' };
      if (response.status === 429) return { kind: 'too-many' };
      return fail(response);
    },

    async passkeyEnrollOptions(token) {
      const response = await call('/auth/passkey/enroll/options', {
        method: 'POST',
        body: { token },
      });
      if (response.status === 404) return null;
      if (!response.ok) return fail(response);
      return (await response.json()) as PasskeyCeremony;
    },

    async passkeyEnroll(token, ceremony, credential, name) {
      const response = await call('/auth/passkey/enroll', {
        method: 'POST',
        body: { token, ceremony, credential, name },
      });
      if (response.status === 404 || response.status === 400) return null;
      if (!response.ok) return fail(response);
      return ((await response.json()) as { back: string }).back;
    },

    async logout() {
      const response = await call('/auth/logout', { method: 'POST' });
      if (!response.ok && response.status !== 401) await fail(response);
      if (response.status === 200 && response.headers.get('content-type')?.includes('json')) {
        const { redirect } = (await response.json()) as { redirect?: string };
        if (redirect) return { redirect };
      }
      return undefined;
    },

    async changePassword(current, next): Promise<PasswordOutcome> {
      const response = await call('/auth/password', { method: 'POST', body: { current, next } });
      if (response.ok) return { kind: 'ok', account: (await response.json()) as Account };
      if (response.status === 423)
        return { kind: 'locked', until: (await errorOf(response)).until ?? '' };
      if (response.status === 400) {
        const { error } = await errorOf(response);
        if (error === 'wrong_password') return { kind: 'wrong-password' };
        if (error === 'too_short') return { kind: 'too-short' };
        if (error === 'too_long') return { kind: 'too-long' };
        if (error === 'unchanged') return { kind: 'unchanged' };
        if (error === 'demo_account') return { kind: 'demo-account' };
      }
      return fail(response);
    },

    async sync(request: SyncRequest): Promise<SyncResponse> {
      const response = await call('/api/sync', { method: 'POST', body: request });
      if (!response.ok) return fail(response);
      return (await response.json()) as SyncResponse;
    },

    admin: createHttpAdmin(base, fetcher),

    telemetry: {
      async status() {
        const response = await call('/api/telemetry');
        if (!response.ok) return fail(response);
        return (await response.json()) as TelemetryStatus;
      },
      async choose(choice) {
        const response = await call('/api/telemetry/choice', { method: 'PUT', body: choice });
        if (!response.ok) return fail(response);
        return (await response.json()) as TelemetryStatus;
      },
      async report(report) {
        const response = await call('/api/telemetry', { method: 'POST', body: report });
        if (!response.ok) await fail(response);
      },
      async crash(report) {
        const response = await call('/api/crash-reports', { method: 'POST', body: report });
        if (!response.ok && response.status !== 404) await fail(response);
      },
    },

    account: {
      async signInMethods() {
        const response = await call('/api/account/sign-in');
        if (!response.ok) return fail(response);
        return (await response.json()) as SignInMethods;
      },
      async unlink(provider, subject) {
        const response = await call(
          `/api/account/identities/${encodeURIComponent(provider)}/${encodeURIComponent(subject)}`,
          { method: 'DELETE' },
        );
        if (response.status === 409) return 'last-way-in';
        if (!response.ok && response.status !== 404) return fail(response);
        return 'ok';
      },
      async stats() {
        const response = await call('/api/account/stats');
        if (!response.ok) return fail(response);
        return (await response.json()) as UserStats;
      },
      async email() {
        const response = await call('/api/account/email');
        if (!response.ok) return fail(response);
        return (await response.json()) as AccountEmail;
      },
      async setEmail(email) {
        const response = await call('/api/account/email', { method: 'PUT', body: { email } });
        if (response.status === 400) return 'invalid';
        if (!response.ok) return fail(response);
        return (await response.json()) as AccountEmail;
      },
      async supporter() {
        const response = await call('/api/account/supporter');
        if (!response.ok) return fail(response);
        return (await response.json()) as SupporterStatus;
      },
      async enterSupporterKey(key): Promise<SupporterStatus | SupporterRefusal> {
        const response = await call('/api/account/supporter', { method: 'PUT', body: { key } });
        const refused = await supporterRefusal(response);
        if (refused) return refused;
        if (!response.ok) return fail(response);
        return (await response.json()) as SupporterStatus;
      },
      async removeSupporterKey() {
        const response = await call('/api/account/supporter', { method: 'DELETE' });
        if (!response.ok) await fail(response);
      },
      async resendConfirmation() {
        const response = await call('/api/account/email/confirm', { method: 'POST' });
        if (!response.ok) return fail(response);
        return (await response.json()) as AccountEmail;
      },
      async passkeys() {
        const response = await call('/api/account/passkeys');
        if (!response.ok) return fail(response);
        return (await response.json()) as PasskeyList;
      },
      async passkeyOptions() {
        const response = await call('/api/account/passkeys/options', { method: 'POST', body: {} });
        if (response.status === 403 && (await errorOf(response.clone())).error === 'sign_in_again')
          return 'sign-in-again';
        if (!response.ok) return fail(response);
        return (await response.json()) as PasskeyCeremony;
      },
      async confirmPassword(password) {
        const response = await call('/auth/confirm', { method: 'POST', body: { password } });
        if (response.status === 400) return 'wrong-password';
        if (response.status === 409) return 'no-password';
        if (response.status === 423)
          return { kind: 'locked', until: (await errorOf(response)).until ?? '' };
        if (!response.ok) return fail(response);
        return 'ok';
      },
      async addPasskey(ceremony, credential, name) {
        const response = await call('/api/account/passkeys', {
          method: 'POST',
          body: { ceremony, credential, name },
        });
        if (response.status === 400) return 'invalid';
        if (!response.ok) return fail(response);
        return (await response.json()) as PasskeyInfo;
      },
      async renamePasskey(id, name) {
        const response = await call(`/api/account/passkeys/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: { name },
        });
        if (!response.ok) await fail(response);
      },
      async removePasskey(id) {
        const response = await call(`/api/account/passkeys/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (response.status === 409) return 'last-way-in';
        if (!response.ok && response.status !== 404) return fail(response);
        return 'ok';
      },
      async removePassword(current) {
        const response = await call('/api/account/password/remove', {
          method: 'POST',
          body: { current },
        });
        if (response.status === 409) return 'last-way-in';
        if (response.status === 400) return 'wrong-password';
        if (response.status === 423)
          return { kind: 'locked', until: (await errorOf(response)).until ?? '' };
        if (!response.ok) return fail(response);
        return 'ok';
      },
      async deletion() {
        const response = await call('/api/account/delete');
        // A server from before it: nothing to offer.
        if (response.status === 404) return null;
        if (!response.ok) return fail(response);
        return (await response.json()) as AccountDeletion;
      },
      async deleteAccount(password): Promise<AccountDeleteOutcome> {
        const response = await call('/api/account/delete', {
          method: 'POST',
          body: { password: password ?? null },
        });
        if (response.ok) {
          const { removedAt } = (await response.json()) as { removedAt: string };
          return { kind: 'deleted', removedAt };
        }
        if (response.status === 400) return { kind: 'wrong-password' };
        if (response.status === 423)
          return { kind: 'locked', until: (await errorOf(response)).until ?? '' };
        if (response.status === 409) return { kind: 'last-super-admin' };
        if (response.status === 404) return { kind: 'gone' };
        if (response.status === 429) return { kind: 'too-many' };
        if (response.status === 403) {
          const { error } = await errorOf(response);
          return { kind: error === 'sign_in_again' ? 'sign-in-again' : 'refused' };
        }
        return fail(response);
      },
      async startOverInfo() {
        const response = await call('/api/account/start-over');
        // A server from before it: nothing to offer.
        if (response.status === 404) return null;
        if (!response.ok) return fail(response);
        return (await response.json()) as StartOverInfo;
      },
      async startOver(password): Promise<StartOverOutcome> {
        const response = await call('/api/account/start-over', {
          method: 'POST',
          body: { password: password ?? null },
        });
        if (response.ok) {
          const { erased, handedOn } = (await response.json()) as {
            erased: number;
            handedOn: number;
          };
          return { kind: 'started-over', erased, handedOn };
        }
        if (response.status === 423)
          return { kind: 'locked', until: (await errorOf(response)).until ?? '' };
        if (response.status === 400) return { kind: 'wrong-password' };
        if (response.status === 404) return { kind: 'gone' };
        if (response.status === 429) return { kind: 'too-many' };
        if (response.status === 403) {
          const { error } = await errorOf(response);
          return { kind: error === 'sign_in_again' ? 'sign-in-again' : 'refused' };
        }
        return fail(response);
      },
    },

    friends: {
      async code(rotate = false) {
        const response = await call('/api/friends/code', rotate ? { method: 'POST' } : undefined);
        if (!response.ok) return fail(response);
        return (await response.json()) as { code: string; link: string | null };
      },
      async preview(code) {
        const response = await call(`/api/friends/link/${encodeURIComponent(code)}`);
        if (response.status === 429) throw tooMany(response);
        if (response.status === 404) return null;
        if (!response.ok) return fail(response);
        return (await response.json()) as ProfilePreview;
      },
      async accept(code) {
        const response = await call(`/api/friends/link/${encodeURIComponent(code)}`, {
          method: 'POST',
        });
        if (response.status === 404) return null;
        if (!response.ok) return fail(response);
        const body = (await response.json()) as { friendshipId: string; state?: FriendLinkState };
        // A server from before U5 sends no state: friends at once.
        return { friendshipId: body.friendshipId, state: body.state ?? 'accepted' };
      },
      async lookup(query) {
        const response = await call(`/api/users/lookup?q=${encodeURIComponent(query)}`);
        if (response.status === 429) throw tooMany(response);
        if (response.status === 404) return null;
        if (!response.ok) return fail(response);
        return (await response.json()) as ProfilePreview;
      },
    },

    notifications: {
      async list() {
        const response = await call('/api/notifications');
        if (!response.ok) return fail(response);
        return (await response.json()) as { items: ServerNotification[]; unread: number };
      },
      async read(ids) {
        const response = await call('/api/notifications/read', { method: 'POST', body: { ids } });
        if (!response.ok) return fail(response);
      },
      async clear(ids) {
        const response = await call('/api/notifications/clear', { method: 'POST', body: { ids } });
        if (!response.ok) return fail(response);
      },
    },

    apiKeys: {
      async list() {
        const response = await call('/api/account/api-keys');
        if (!response.ok) return fail(response);
        return (await response.json()) as ApiKeyInfo[];
      },
      async create(input) {
        const response = await call('/api/account/api-keys', { method: 'POST', body: input });
        if (response.status === 400) {
          const body = (await response.json().catch(() => ({}))) as { message?: string };
          return { problem: body.message ?? 'The key could not be made.' };
        }
        if (!response.ok) return fail(response);
        return (await response.json()) as { key: ApiKeyInfo; token: string };
      },
      async revoke(id) {
        const response = await call(`/api/account/api-keys/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (!response.ok && response.status !== 404) return fail(response);
      },
    },

    calendars: createHttpCalendars(call, fail, (response) => tooMany(response).retryAfterSeconds),

    cliSignIn: {
      async lookup(code) {
        const response = await call('/api/v1/cli/lookup', {
          method: 'POST',
          body: { userCode: code },
        });
        if (!response.ok) return { problem: cliProblem(response.status) };
        return (await response.json()) as CliSignInRequest;
      },
      async approve(code, admin) {
        const response = await call('/api/v1/cli/approve', {
          method: 'POST',
          body: { userCode: code, admin },
        });
        if (!response.ok) return { problem: cliProblem(response.status) };
        return (await response.json()) as { keyName: string };
      },
      async deny(code) {
        const response = await call('/api/v1/cli/deny', {
          method: 'POST',
          body: { userCode: code },
        });
        return response.ok ? null : { problem: cliProblem(response.status) };
      },
    },

    updates: {
      async latest() {
        const response = await call('/api/updates');
        if (response.status === 404) return null;
        if (!response.ok) return fail(response);
        return (await response.json()) as UpdateInfo;
      },
    },

    history: {
      async task(taskId) {
        const response = await call(`/api/tasks/${encodeURIComponent(taskId)}/history`);
        if (response.status === 404) return [];
        if (!response.ok) return fail(response);
        return (await response.json()) as HistoryEntry[];
      },
    },

    push: {
      async key() {
        const response = await call('/api/push/key');
        if (!response.ok) return fail(response);
        return ((await response.json()) as { publicKey: string }).publicKey;
      },
      async subscribe(subscription) {
        const response = await call('/api/push/subscriptions', {
          method: 'POST',
          body: subscription,
        });
        if (!response.ok) return fail(response);
      },
      async unsubscribe(endpoint) {
        const response = await call('/api/push/unsubscribe', {
          method: 'POST',
          body: { endpoint },
        });
        if (!response.ok) return fail(response);
      },
    },

    reminders: {
      async snoozes() {
        const response = await call('/api/reminders/snoozes');
        // A server from before per-person snoozes (audit B3) keeps them in the task instead.
        if (response.status === 404) return [];
        if (!response.ok) return fail(response);
        return (await response.json()) as Snooze[];
      },
      async act(press) {
        const response = await call('/api/reminders/act', { method: 'POST', body: press });
        // The task is gone or no longer mine: nothing to stop.
        if (response.status === 404) return;
        if (!response.ok) return fail(response);
      },
    },

    events(onChange, onClosed) {
      // Server-Sent Events; the browser reconnects by itself after a drop, but not after an
      // answer that is not a stream (a 429 from the stream cap, a proxy's 502): it closes.
      if (typeof EventSource === 'undefined') return () => undefined;
      const source = new EventSource(`${base}/api/events`, { withCredentials: true });
      source.addEventListener('error', () => {
        // 2 is EventSource.CLOSED; while it reconnects it is 0 (CONNECTING).
        if (source.readyState === 2) onClosed?.();
      });
      source.addEventListener('changed', (event) => {
        try {
          onChange(JSON.parse((event as MessageEvent<string>).data) as ChangeEvent);
        } catch {
          // A malformed event: the next timer sync catches up anyway.
        }
      });
      return () => source.close();
    },
  };
}

/** A refused code, as the /cli page explains it. */
function cliProblem(status: number): CliSignInProblem {
  if (status === 404) return 'not_found';
  if (status === 429) return 'too_many_tries';
  if (status === 401 || status === 403) return 'not_allowed';
  return 'failed';
}
