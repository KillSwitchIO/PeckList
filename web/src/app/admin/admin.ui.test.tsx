import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '../../adapters/memory-storage.ts';
import type {
  AccountRole,
  AdminApi,
  AdminGroup,
  AdminInvite,
  AdminUser,
  AuditEntry,
  AuditQuery,
  OidcMapping,
  PendingSignIn,
} from '../../ports/admin.ts';
import { FakeBackend, fakeSupporterKey, readFakeSupporterKey } from '../../test/fakeTransport.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';
import { createSyncEngine } from '../sync/syncEngine.ts';
import { FakeShell } from '../../test/fakeShell.ts';
import { setNativeShell } from '../native/shell.ts';

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  mockViewport('desktop');
});

/** The admin API in memory: just enough server behavior for the screens. */
function memoryAdmin(benId: string) {
  const user = (id: string, username: string, role: AccountRole = 'user'): AdminUser => ({
    id,
    username,
    role,
    disabled: false,
    createdAt: '2026-10-22T08:00:00Z',
    groups: [],
    hasPassword: true,
    mustChangePassword: false,
    providers: [],
  });
  const state = {
    users: [
      user(benId, 'ben', 'superadmin'),
      { ...user('U2', 'sam'), email: 'sam@example.com', emailConfirmed: true, passkeys: 1 },
    ],
    resetLinks: [] as string[],
    serverCrashes: [
      {
        fingerprint: 'a1b2c3d4',
        count: 3,
        firstAt: '2026-11-03T08:00:00Z',
        lastAt: '2026-11-04T08:00:00Z',
        report: { kind: 'NullReferenceException', version: '0.8.0', stack: 'at Sync', logs: [] },
      },
    ],
    sentCrashes: [] as string[],
    serverSupporter: null as { purchased: string; kind: 'person' | 'server' } | null,
    passkeys: [
      {
        id: 'pk1',
        name: 'Pixel',
        createdAt: '2026-11-01T08:00:00Z',
        lastUsedAt: null,
        synced: true,
      },
    ],
    mailedInvites: [] as string[],
    groups: [] as AdminGroup[],
    friendships: [] as [string, string][],
    page: {} as Record<string, string>,
    restarted: false,
    telemetry: { installId: 'id-1', noticeSeen: false },
    /** Signed in as a plain admin: sign-in settings come locked, as the server sends them. */
    signInLocked: false,
    setupDone: true,
    backups: [] as { name: string; taken: string; size: number }[],
    restores: [] as { source: unknown; username: string | null }[],
    deleted: [] as string[],
    linked: [] as string[],
    handedOver: [] as { from: string; to: string; ids: string[] }[],
    window: null as string | null,
    unbindRefused: false,
    /** Provider accounts: who they sign into. */
    identities: [
      { provider: 'pocket', subject: 'kim-sub-1', username: 'kim', accountId: 'U2' },
    ] as { provider: string; subject: string; username: string; accountId: string }[],
    mappings: [
      {
        provider: 'pocket',
        providerUsername: 'boss',
        accountId: benId,
        accountUsername: 'ben',
        source: 'settings',
        createdAt: null,
      },
    ] as OidcMapping[],
    registration: 'invite' as 'open' | 'invite' | 'closed',
    /** No PUBLIC_URL on a public name: the server makes no links (S16). */
    noPublicUrl: false,
    invites: [] as AdminInvite[],
    pending: [
      {
        provider: 'pocket',
        subject: 'kim-sub',
        username: 'kim',
        displayName: 'Kim Lee',
        email: 'kim@example.com',
        groups: ['family'],
        firstSeen: '2026-10-22T08:00:00Z',
        lastSeen: '2026-10-22T08:00:00Z',
      },
    ] as PendingSignIn[],
  };
  const ok = <T,>(value: T) => Promise.resolve({ ok: true as const, value });
  const entry = (fields: Partial<AuditEntry> & Pick<AuditEntry, 'id' | 'type'>): AuditEntry => ({
    time: '2026-10-22T09:00:00Z',
    kind: 'event',
    outcome: 'ok',
    actorId: null,
    actorName: null,
    impersonatorId: null,
    impersonatorName: null,
    targetId: null,
    targetName: null,
    ip: '192.168.1.20',
    device: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Gecko/20100101 Firefox/131.0',
    method: null,
    route: null,
    status: null,
    durationMs: null,
    requestId: '0HN1',
    detail: null,
    ...fields,
  });
  const audit = [
    entry({
      id: 'A3',
      type: 'admin.role-changed',
      actorName: 'ben',
      targetName: 'sam',
      detail: 'role admin',
    }),
    entry({
      id: 'A2',
      type: 'auth.sign-in',
      outcome: 'failed',
      targetName: 'sam',
      ip: '203.0.113.9',
    }),
    entry({ id: 'A1', type: 'auth.sign-in', actorName: 'ben', impersonatorName: null }),
    entry({
      id: 'R1',
      kind: 'access',
      type: 'request',
      actorName: 'ben',
      method: 'POST',
      route: '/api/sync',
      status: 200,
      durationMs: 23,
    }),
  ];
  const auditQueries: AuditQuery[] = [];
  const months = (last: number) =>
    Array.from({ length: 12 }, (_, index) => ({
      month: `${index < 2 ? 2025 : 2026}-${String(((index + 10) % 12) + 1).padStart(2, '0')}`,
      closed: index === 11 ? last : index,
    }));
  const personStats = (
    id: string,
    username: string,
    open: number,
    closed: number,
    lastActive: string | null,
  ) => ({
    id,
    username,
    openTasks: open,
    closedTasks: closed,
    closedThisMonth: 1,
    createdTasks: open + closed,
    lists: 3,
    sharedLists: 1,
    storageBytes: 1536,
    devices: 2,
    lastActive,
    closedByMonth: months(1),
  });
  const output = (name: string, destination: string, healthy: boolean) => ({
    name,
    destination,
    healthy,
    sent: healthy ? 120 : 0,
    dropped: healthy ? 0 : 35,
    failures: healthy ? 0 : 4,
    queued: 0,
    lastSent: null,
    lastFailure: null,
    lastError: healthy ? null : 'HttpRequestException: Connection refused (loki:3100)',
  });
  const settingsView = () => ({
    pendingRestart: Object.keys(state.page).length > 0,
    problem: null,
    mailProviders: [
      {
        name: 'gmail',
        displayName: 'Gmail',
        sets: { SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '587', SMTP_TLS: 'starttls' },
        suggests: {},
      },
      {
        name: 'amazon-ses',
        displayName: 'Amazon SES',
        sets: { SMTP_PORT: '587', SMTP_TLS: 'starttls' },
        suggests: { SMTP_HOST: 'email-smtp.us-east-1.amazonaws.com' },
      },
    ],
    settings: [
      {
        key: 'REGISTRATION',
        group: 'sign-in',
        kind: 'choice' as const,
        choices: ['open', 'invite', 'closed'],
        default: 'invite',
        value: state.page.REGISTRATION ?? null,
        source: state.page.REGISTRATION ? ('page' as const) : ('default' as const),
        locked: state.signInLocked,
        saved: Boolean(state.page.REGISTRATION),
        live: false,
        superAdminOnly: true,
      },
      {
        key: 'ROLE_MAP_RENEW_DAYS',
        group: 'sign-in',
        kind: 'number' as const,
        choices: null,
        default: '14',
        value: null,
        source: 'default' as const,
        locked: state.signInLocked,
        saved: false,
        live: true,
        superAdminOnly: true,
      },
      {
        key: 'LOG_LEVEL',
        group: 'logging',
        kind: 'choice' as const,
        choices: ['information', 'debug'],
        default: 'information',
        value: null,
        source: 'default' as const,
        locked: false,
        saved: false,
        live: true,
        superAdminOnly: false,
      },
      {
        key: 'LOG_LOKI_URL',
        group: 'log-shipping',
        kind: 'url' as const,
        choices: null,
        default: null,
        value: null,
        source: 'default' as const,
        locked: false,
        saved: false,
        live: true,
        superAdminOnly: false,
      },
      {
        key: 'SMTP_PROVIDER',
        group: 'email',
        kind: 'choice' as const,
        choices: ['custom', 'gmail', 'amazon-ses'],
        default: 'custom',
        value: state.page.SMTP_PROVIDER ?? null,
        source: state.page.SMTP_PROVIDER ? ('page' as const) : ('default' as const),
        locked: false,
        saved: Boolean(state.page.SMTP_PROVIDER),
        live: true,
        superAdminOnly: false,
      },
      {
        key: 'SMTP_PORT',
        group: 'email',
        kind: 'number' as const,
        choices: null,
        default: '587',
        value: state.page.SMTP_PORT || null,
        source: state.page.SMTP_PORT ? ('page' as const) : ('default' as const),
        locked: false,
        saved: Boolean(state.page.SMTP_PORT),
        live: true,
        superAdminOnly: false,
      },
      {
        key: 'SMTP_HOST',
        group: 'email',
        kind: 'text' as const,
        choices: null,
        default: null,
        value: state.page.SMTP_HOST ?? 'smtp.example.com',
        source: 'environment' as const,
        locked: false,
        saved: false,
        live: true,
        superAdminOnly: false,
      },
      {
        key: 'TELEMETRY',
        group: 'telemetry',
        kind: 'flag' as const,
        choices: null,
        default: 'true',
        value: state.page.TELEMETRY ?? null,
        source: state.page.TELEMETRY ? ('page' as const) : ('default' as const),
        locked: false,
        saved: Boolean(state.page.TELEMETRY),
        live: true,
        superAdminOnly: false,
      },
      {
        key: 'SNAPSHOT_KEEP',
        group: 'backups',
        kind: 'number' as const,
        choices: null,
        default: '14',
        value: '5',
        source: 'environment' as const,
        locked: true,
        saved: false,
        live: false,
      },
      {
        key: 'DB_CONNECTION_STRING',
        group: 'environment',
        kind: 'secret' as const,
        choices: null,
        default: null,
        value: '********',
        source: 'environment' as const,
        locked: true,
        saved: false,
        live: false,
      },
    ],
  });
  const api: AdminApi = {
    users: () => Promise.resolve(state.users.map((each) => ({ ...each }))),
    addUser: (username, role) => {
      if (state.users.some((each) => each.username === username)) {
        return Promise.resolve({ ok: false, reason: 'taken' });
      }
      state.users.push({
        ...user(`U${state.users.length + 1}`, username, role),
        mustChangePassword: true,
      });
      return ok({ id: 'new', password: 'generated-secret-1' });
    },
    setRole: (id, role) => {
      state.users = state.users.map((each) => (each.id === id ? { ...each, role } : each));
      return ok(undefined);
    },
    setDisabled: (id, disabled) => {
      state.users = state.users.map((each) => (each.id === id ? { ...each, disabled } : each));
      return ok(undefined);
    },
    resetPassword: () => ok('reset-secret-2'),
    loginLink: () =>
      state.noPublicUrl
        ? Promise.resolve({ ok: false as const, reason: 'needs-public-url' as const })
        : ok({ url: 'https://tasks.example.com/auth/link/abc', expires: '' }),
    sendResetLink: (id) => {
      state.resetLinks.push(id);
      return ok(undefined);
    },
    passkeys: () => Promise.resolve([...state.passkeys]),
    removePasskey: (_, passkeyId) => {
      state.passkeys = state.passkeys.filter((each) => each.id !== passkeyId);
      return ok(undefined);
    },
    invites: () =>
      Promise.resolve({ registration: state.registration, invites: [...state.invites] }),
    createInvite: ({ days, uses, note, sendTo }) => {
      if (state.registration === 'closed') {
        return Promise.resolve({ ok: false as const, reason: 'registration-closed' as const });
      }
      if (state.noPublicUrl) {
        return Promise.resolve({ ok: false as const, reason: 'needs-public-url' as const });
      }
      const invite: AdminInvite = {
        id: `I${state.invites.length + 1}`,
        note: note || null,
        createdBy: 'ben',
        createdAt: '2026-10-23T08:00:00Z',
        expires: new Date(Date.UTC(2026, 9, 23 + days, 8)).toISOString(),
        maxUses: uses,
        uses: 0,
        usedBy: [],
      };
      state.invites.unshift(invite);
      if (sendTo) state.mailedInvites.push(sendTo);
      return ok({
        url: `https://tasks.example.com/join/token-${invite.id}`,
        invite,
        ...(sendTo ? { sent: true } : {}),
      });
    },
    revokeInvite: (id) => {
      state.invites = state.invites.filter((each) => each.id !== id);
      return Promise.resolve();
    },
    identities: () => Promise.resolve([]),
    impersonate: (_, reason) =>
      reason.trim().length < 3
        ? Promise.resolve({ ok: false as const, reason: 'reason-required' as const })
        : ok({ token: 'view-token', expires: '' }),
    unlink: () => ok({ stranded: false }),
    friends: (id) =>
      Promise.resolve(
        state.friendships
          .filter((pair) => pair.includes(id))
          .map((pair) => {
            const other = pair.find((each) => each !== id)!;
            const found = state.users.find((each) => each.id === other)!;
            return { userId: other, username: found.username, state: 'accepted' as const };
          }),
      ),
    makeFriends: (a, b) => {
      state.friendships.push([a, b]);
      return Promise.resolve();
    },
    endFriendship: (a, b) => {
      state.friendships = state.friendships.filter(
        (pair) => !(pair.includes(a) && pair.includes(b)),
      );
      return Promise.resolve();
    },
    shared: () =>
      Promise.resolve([
        { kind: 'list' as const, id: 'L1', name: 'Chores', people: 3 },
        { kind: 'group' as const, id: 'G9', name: 'Household', people: 4 },
      ]),
    handOver: (from, to, ids) => {
      state.handedOver.push({ from, to, ids: ids ?? [] });
      return Promise.resolve(ids?.length ?? 0);
    },
    groups: () =>
      Promise.resolve(state.groups.map((each) => ({ ...each, members: [...each.members] }))),
    addGroup: (name, offeredForSharing) => {
      state.groups.push({
        id: `G${state.groups.length + 1}`,
        name,
        offeredForSharing,
        createdAt: '',
        members: [],
      });
      return ok(undefined);
    },
    updateGroup: (id, change) => {
      state.groups = state.groups.map((each) => (each.id === id ? { ...each, ...change } : each));
      return ok(undefined);
    },
    deleteGroup: (id) => {
      state.groups = state.groups.filter((each) => each.id !== id);
      return Promise.resolve();
    },
    setMember: (groupId, accountId, member) => {
      const group = state.groups.find((each) => each.id === groupId)!;
      group.members = member
        ? [...group.members, { accountId, sources: ['manual'] }]
        : group.members.filter((each) => each.accountId !== accountId);
      return Promise.resolve();
    },
    backups: () => Promise.resolve([...state.backups]),
    backUpNow: () => {
      state.backups.unshift({
        name: 'pecklist-20261022-120000.json',
        taken: '2026-10-22T12:00:00Z',
        size: 2048,
      });
      return Promise.resolve('pecklist-20261022-120000.json');
    },
    backupUrl: (name) => `/api/admin/backups/${name}`,
    exportUrl: () => '/api/admin/export',
    userExportUrl: (id) => `/api/admin/users/${id}/export`,
    restoreUser: (source, username) => {
      state.restores.push({ source, username: username ?? null });
      return !username && 'backup' in source
        ? Promise.resolve({
            ok: false as const,
            message: 'say whose data to restore from this server backup',
          })
        : Promise.resolve({
            ok: true as const,
            value: {
              username: username ?? 'sam',
              created: false,
              restored: 12,
              removed: 1,
              dropped: 0,
            },
          });
    },
    restoreServer: (source) => {
      state.restores.push({ source, username: 'everyone' });
      return Promise.resolve({ ok: true as const });
    },
    settings: () => Promise.resolve(settingsView()),
    saveSettings: (values) => {
      if (values.REGISTRATION === 'maybe') {
        return Promise.resolve({
          ok: false as const,
          message: "REGISTRATION: 'maybe' is not one of open, invite, closed",
        });
      }
      Object.assign(state.page, values);
      return Promise.resolve({ ok: true as const, value: settingsView() });
    },
    restart: () => {
      state.restarted = true;
      return Promise.resolve();
    },
    sendTestMail: (to) =>
      Promise.resolve(
        to.endsWith('@example.com')
          ? { ok: true as const }
          : { ok: false as const, message: 'The mail server said no: 550 relay denied' },
      ),
    telemetry: () =>
      Promise.resolve({
        enabled: state.page.TELEMETRY !== 'false',
        url: 'https://telemetry.example.test/v1/ping',
        sentAt: null,
        noticeSeen: state.telemetry.noticeSeen,
        report: { installId: state.telemetry.installId, version: '0.3.0', scale: { users: '2-5' } },
      }),
    renewTelemetryId: () => {
      state.telemetry.installId = 'id-2';
      return Promise.resolve();
    },
    telemetryNoticeSeen: () => {
      state.telemetry.noticeSeen = true;
      return Promise.resolve();
    },
    serverSupporter: () => Promise.resolve(state.serverSupporter),
    enterServerSupporterKey: (text) => {
      const read = readFakeSupporterKey(text);
      if (typeof read === 'string') return Promise.resolve(read);
      if (read.kind !== 'server') return Promise.resolve('wrong-kind' as const);
      state.serverSupporter = read;
      return Promise.resolve(read);
    },
    removeServerSupporterKey: () => {
      state.serverSupporter = null;
      return Promise.resolve();
    },
    crashReports: () => Promise.resolve({ enabled: true, crashes: [...state.serverCrashes] }),
    sendCrashReport: (fingerprint) => {
      state.sentCrashes.push(fingerprint);
      state.serverCrashes = state.serverCrashes.filter((each) => each.fingerprint !== fingerprint);
      return Promise.resolve();
    },
    forgetCrashReport: (fingerprint) => {
      state.serverCrashes = state.serverCrashes.filter((each) => each.fingerprint !== fingerprint);
      return Promise.resolve();
    },
    logging: () =>
      Promise.resolve({
        level: 'information',
        overrides: {},
        outputs: [
          output('console', 'standard output', true),
          output('loki', 'http://loki:3100/loki/api/v1/push', false),
        ],
      }),
    debugDumpUrl: () => '/api/admin/debug-dump',
    audit: (query) => {
      auditQueries.push(query);
      const entries = audit.filter(
        (each) =>
          each.kind === query.kind &&
          (!query.outcome || each.outcome === query.outcome) &&
          (!query.type || each.type.startsWith(query.type)) &&
          (!query.text || JSON.stringify(each).includes(query.text)),
      );
      return Promise.resolve({ entries, more: false });
    },
    deleteUser: (id) => {
      state.deleted.push(id);
      state.users = state.users.map((each) =>
        each.id === id
          ? {
              ...each,
              disabled: true,
              deletedAt: '2026-10-22T12:00:00Z',
              removedAt: '2026-10-29T12:00:00Z',
            }
          : each,
      );
      return ok('2026-10-29T12:00:00Z');
    },
    linkIdentity: (id, provider, subject) => {
      if (subject === 'someone-elses')
        return Promise.resolve({ ok: false as const, reason: 'linked-elsewhere' as const });
      state.linked.push(`${id}:${provider}:${subject}`);
      state.pending = state.pending.filter((each) => each.subject !== subject);
      return ok(undefined);
    },
    restoreAccount: (id) => {
      state.users = state.users.map((each) =>
        each.id === id ? { ...each, disabled: false, deletedAt: null, removedAt: null } : each,
      );
      return ok(undefined);
    },
    removeNow: (id) => {
      state.users = state.users.filter((each) => each.id !== id);
      return ok(undefined);
    },
    setup: () => Promise.resolve({ done: state.setupDone }),
    finishSetup: () => {
      state.setupDone = true;
      return Promise.resolve();
    },
    stats: () =>
      Promise.resolve({
        computed: '2026-10-22T12:00:00Z',
        timeZone: 'Europe/Berlin',
        users: 2,
        openTasks: 12,
        closedTasks: 40,
        closedThisMonth: 5,
        lists: 6,
        sharedLists: 2,
        storageBytes: 3 * 1024 * 1024,
        closedByMonth: months(3),
        people: [
          personStats('U2', 'sam', 2, 30, null),
          personStats(benId, 'ben', 10, 10, '2026-10-22T09:00:00Z'),
        ],
      }),
    auditCsvUrl: (query) =>
      `/api/admin/audit.csv?kind=${query.kind}&outcome=${query.outcome ?? ''}`,
    providers: () =>
      Promise.resolve([
        { name: 'pocket', displayName: 'Pocket ID', linked: 2, migrationWindowUntil: state.window },
      ]),
    unbindAll: (provider) => {
      if (state.unbindRefused) {
        return Promise.resolve({ ok: false as const, reason: 'admin-linked' as const });
      }
      state.identities = state.identities.filter((each) => each.provider !== provider);
      return Promise.resolve({ ok: true as const, value: { unbound: 2, stranded: ['kim'] } });
    },
    openMigrationWindow: () => {
      state.window = '2026-10-23T08:00:00Z';
      return Promise.resolve(state.window);
    },
    closeMigrationWindow: () => {
      state.window = null;
      return Promise.resolve();
    },
    pending: () => Promise.resolve([...state.pending]),
    approve: (_, subject) => {
      state.pending = state.pending.filter((each) => each.subject !== subject);
      return Promise.resolve();
    },
    dismiss: () => Promise.resolve(),
    oidc: () =>
      Promise.resolve({
        providers: [
          {
            name: 'pocket',
            displayName: 'Pocket ID',
            linkByUsername: 'true' as const,
            autoCreate: true,
            linkByEmail: false,
            migrationWindowUntil: null,
          },
        ],
        accounts: state.users.map((each) => ({
          id: each.id,
          username: each.username,
          role: each.role,
          disabled: each.disabled,
          identities: state.identities
            .filter((identity) => identity.accountId === each.id)
            .map((identity) => ({
              provider: identity.provider,
              displayName: 'Pocket ID',
              subject: identity.subject,
              email: null,
              username: identity.username,
              linkedAt: '2026-10-22T08:00:00Z',
              lastUsedAt: '2026-10-22T08:00:00Z',
            })),
        })),
        mappings: state.mappings.map((each) => ({ ...each })),
      }),
    saveMapping: (provider, providerUsername, accountId) => {
      if (
        state.mappings.some(
          (each) => each.source === 'settings' && each.providerUsername === providerUsername,
        )
      ) {
        return Promise.resolve({ ok: false, reason: 'set-by-settings' });
      }
      state.mappings.push({
        provider,
        providerUsername: providerUsername.toLowerCase(),
        accountId,
        accountUsername: state.users.find((each) => each.id === accountId)?.username ?? accountId,
        source: 'admin',
        createdAt: '2026-10-22T09:00:00Z',
      });
      return Promise.resolve({ ok: true, value: undefined });
    },
    removeMapping: (_, providerUsername) => {
      state.mappings = state.mappings.filter((each) => each.providerUsername !== providerUsername);
      return Promise.resolve({ ok: true, value: undefined });
    },
    moveIdentity: (_, subject, accountId) => {
      const identity = state.identities.find((each) => each.subject === subject)!;
      const from = identity.accountId;
      identity.accountId = accountId;
      const stranded = state.identities.some((each) => each.accountId === from) ? [] : ['sam'];
      return Promise.resolve({ ok: true, value: { stranded } });
    },
  };
  return { api, state, auditQueries };
}

async function adminApp(
  role: AccountRole,
  path = '/admin',
  options: {
    setupDone?: boolean;
    path?: string;
    registration?: 'open' | 'invite' | 'closed';
    prepare?: (state: ReturnType<typeof memoryAdmin>['state']) => void;
  } = {},
) {
  const backend = new FakeBackend();
  const ben = backend.addAccount('ben', 'correct horse battery', { role });
  const transport = backend.device();
  transport.session = 'ben';
  const admin = memoryAdmin(ben.id);
  if (options.setupDone !== undefined) admin.state.setupDone = options.setupDone;
  if (options.registration) admin.state.registration = options.registration;
  options.prepare?.(admin.state);
  transport.admin = admin.api;
  const store = testStore();
  const sync = createSyncEngine({
    transport,
    workspace: store,
    storage: createMemoryStorage(),
    debounceMs: 60_000,
    intervalMs: 600_000,
  });
  await renderApp(options.path ?? path, store, sync);
  return admin;
}

describe('admin', () => {
  it('is only for admins', async () => {
    await adminApp('user', '/today');
    await userEvent.click(await screen.findByRole('button', { name: /^Account: / }));
    expect(await screen.findByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Admin' })).toBeNull();
  });

  it('turns plain users away at the address too', async () => {
    await adminApp('user');
    expect(
      await screen.findByText('Only admins of this server can open this page.'),
    ).toBeInTheDocument();
  });

  it('on a phone is a list of subjects, each a page with a way back (PL-128)', async () => {
    mockViewport('phone');
    await adminApp('superadmin', '/admin');
    const nav = await screen.findByRole('navigation', { name: 'Admin' });
    for (const name of [
      'Users',
      'Groups',
      'Sign-in',
      'General',
      'Email',
      'Backups',
      'Logs',
      'Stats',
    ]) {
      expect(within(nav).getByRole('link', { name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
    await userEvent.click(within(nav).getByRole('link', { name: /^Stats/ }));
    expect(await screen.findByRole('heading', { name: 'Stats' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Server totals' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    expect(await screen.findByRole('navigation', { name: 'Admin' })).toBeInTheDocument();
  });

  it("shows when a provider's role renews by, in plain text (S10)", async () => {
    await adminApp('superadmin', '/admin', {
      prepare: (state) => {
        state.users.push({
          id: 'U9',
          username: 'lee',
          role: 'admin',
          disabled: false,
          createdAt: '2026-10-22T08:00:00Z',
          groups: [],
          hasPassword: false,
          mustChangePassword: false,
          providers: ['pocket'],
          roleRenewsBy: '2026-11-23T08:00:00Z',
          roleProvider: 'pocket',
        });
      },
    });
    const list = await screen.findByRole('list', { name: 'Users' });
    const renews = new Date('2026-11-23T08:00:00Z').toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      ...(new Date().getFullYear() !== 2026 ? { year: 'numeric' } : {}),
    });
    expect(await within(list).findByRole('listitem', { name: 'lee' })).toHaveTextContent(
      `Admin · Renews by ${renews} · pocket`,
    );
    // A role set by hand says nothing of renewing.
    expect(within(list).getByRole('listitem', { name: 'sam' })).not.toHaveTextContent(/Renews/);
  });

  it('adds people, resets passwords and turns accounts off', async () => {
    const { state } = await adminApp('superadmin');
    const list = await screen.findByRole('list', { name: 'Users' });
    expect(await within(list).findByRole('listitem', { name: 'sam' })).toHaveTextContent(
      'User · Password',
    );

    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
    const add = await screen.findByRole('dialog', { name: 'Add user' });
    await userEvent.type(within(add).getByLabelText(/Username/), 'Zoe');
    await userEvent.click(within(add).getByRole('button', { name: 'Add' }));
    const shown = await screen.findByRole('dialog', { name: 'Password for zoe' });
    expect(shown).toHaveTextContent('generated-secret-1');
    await userEvent.click(within(shown).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await within(list).findByRole('listitem', { name: 'zoe' })).toHaveTextContent(
      'Must choose a password',
    );

    await userEvent.click(within(list).getByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Reset password' }));
    expect(await screen.findByRole('dialog', { name: 'New password for sam' })).toHaveTextContent(
      'reset-secret-2',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await userEvent.click(within(list).getByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Turn off' }));
    const confirm = await screen.findByRole('dialog', { name: 'Turn off sam?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Turn off' }));
    await waitFor(() =>
      expect(within(list).getByRole('listitem', { name: 'sam' })).toHaveTextContent('Turned off'),
    );
    expect(state.users.find((each) => each.username === 'sam')?.disabled).toBe(true);

    // The own account cannot be turned off from here.
    await userEvent.click(within(list).getByRole('button', { name: 'Actions for ben' }));
    expect(await screen.findByRole('menuitem', { name: 'Reset password' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Turn off' })).toBeNull();
  });

  it('makes invite links that are shown once, lists them and withdraws them', async () => {
    const { state } = await adminApp('admin');
    await screen.findByRole('list', { name: 'Users' });
    await userEvent.click(screen.getByRole('button', { name: 'Invite' }));
    const make = await screen.findByRole('dialog', { name: 'Invite people' });
    await userEvent.type(within(make).getByLabelText('Who it is for'), 'The Lees');
    await userEvent.click(within(make).getByLabelText('Can be used by'));
    await userEvent.click(await screen.findByRole('option', { name: '5 people' }));
    await userEvent.click(within(make).getByRole('button', { name: 'Create link' }));

    const shown = await screen.findByRole('dialog', { name: 'Invite link' });
    expect(shown).toHaveTextContent('https://tasks.example.com/join/token-I1');
    expect(shown).toHaveTextContent('It works for 5 people until Oct 30');
    await userEvent.click(within(shown).getByRole('button', { name: 'Done' }));
    expect(state.invites[0]).toMatchObject({ note: 'The Lees', maxUses: 5 });

    const invites = await screen.findByRole('list', { name: 'Invite links' });
    expect(within(invites).getByRole('listitem', { name: 'The Lees' })).toHaveTextContent(
      '0 of 5 used',
    );
    await userEvent.click(within(invites).getByRole('button', { name: 'Withdraw The Lees' }));
    const confirm = await screen.findByRole('dialog', { name: 'Withdraw this invite link?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Invite links' })).toBeNull());
    expect(state.invites).toEqual([]);
  });

  it('says invite links do not work while sign-up is closed', async () => {
    await adminApp('admin', '/admin', { registration: 'closed' });
    await screen.findByRole('list', { name: 'Users' });
    await userEvent.click(screen.getByRole('button', { name: 'Invite' }));
    const make = await screen.findByRole('dialog', { name: 'Invite people' });
    expect(make).toHaveTextContent('Sign-up is closed on this server');
    expect(within(make).getByRole('button', { name: 'Create link' })).toBeDisabled();
  });

  it('says a server without PUBLIC_URL makes no sign-in or invite links (S16)', async () => {
    const { state } = await adminApp('superadmin', '/admin/users', {
      prepare: (state) => {
        state.noPublicUrl = true;
      },
    });
    const needs =
      'This server needs PUBLIC_URL set to its address before it can make links. Ask whoever runs it to set it.';
    const list = await screen.findByRole('list', { name: 'Users' });
    await userEvent.click(within(list).getByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Sign-in link' }));
    expect(await screen.findByText(needs)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Invite' }));
    const make = await screen.findByRole('dialog', { name: 'Invite people' });
    await userEvent.click(within(make).getByRole('button', { name: 'Create link' }));
    expect(await within(make).findByText(needs)).toBeInTheDocument();
    expect(state.invites).toEqual([]);
  });

  it('an admin leaves admin accounts to super admins', async () => {
    await adminApp('admin');
    await userEvent.click(await screen.findByRole('button', { name: /^Account: / }));
    expect(await screen.findByRole('menuitem', { name: 'Admin' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    const list = await screen.findByRole('list', { name: 'Users' });
    await userEvent.click(await within(list).findByRole('button', { name: 'Actions for ben' }));
    expect(
      await screen.findByText("Only a super admin can change an admin's account."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Reset password' })).toBeNull();
  });

  it('sets up and ends friendships for people', async () => {
    const { state } = await adminApp('superadmin');
    const list = await screen.findByRole('list', { name: 'Users' });
    await userEvent.click(await within(list).findByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Friends' }));
    const dialog = await screen.findByRole('dialog', { name: "sam's friends" });
    expect(await within(dialog).findByText('No friends yet.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByLabelText('Make friends with'));
    await userEvent.click(await screen.findByRole('option', { name: 'ben' }));
    expect(await within(dialog).findByText('ben')).toBeInTheDocument();
    expect(state.friendships).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'End friendship with ben' }));
    expect(await within(dialog).findByText('No friends yet.')).toBeInTheDocument();
  });

  it("hands someone's shared lists to another person", async () => {
    const { state } = await adminApp('superadmin');
    const list = await screen.findByRole('list', { name: 'Users' });
    await userEvent.click(await within(list).findByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Hand over shared lists' }));
    const dialog = await screen.findByRole('dialog', { name: "Hand over sam's shared lists" });
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: /Household/ }));
    expect(within(dialog).getByRole('button', { name: 'Hand over' })).toBeDisabled();
    await userEvent.click(within(dialog).getByLabelText('New owner'));
    await userEvent.click(await screen.findByRole('option', { name: 'ben' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Hand over' }));
    expect(await screen.findByText('Handed over 1.')).toBeInTheDocument();
    expect(state.handedOver).toEqual([{ from: 'U2', to: expect.any(String), ids: ['L1'] }]);
  });

  it('a super admin opens a tab viewing the app as someone, saying why', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await adminApp('superadmin');
    const list = await screen.findByRole('list', { name: 'Users' });
    await userEvent.click(await within(list).findByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'View as sam' }));
    const dialog = await screen.findByRole('dialog', { name: 'View the app as sam' });
    await userEvent.type(within(dialog).getByLabelText(/Why/), 'ok');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Open' }));
    expect(await within(dialog).findByText('Say why, in a few words.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText(/Why/), ' then, sam asked');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Open' }));
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith('/today#view-as=view-token&name=sam', '_blank'),
    );
    // Not for oneself.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(within(list).getByRole('button', { name: 'Actions for ben' }));
    await screen.findByRole('menuitem', { name: 'Reset password' });
    expect(screen.queryByRole('menuitem', { name: /View as/ })).toBeNull();
    open.mockRestore();
  });

  it('emails a reset link to someone with a confirmed email, and an invite to an address (PL-122)', async () => {
    const { state } = await adminApp('superadmin', '/admin/users');
    const list = await screen.findByRole('list', { name: 'Users' });
    await userEvent.click(within(list).getByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Email a reset link' }));
    expect(
      await screen.findByText('A reset link went to sam@example.com. It works for 30 minutes.'),
    ).toBeInTheDocument();
    expect(state.resetLinks).toEqual(['U2']);
    // Ben has no confirmed email: no such item.
    await userEvent.click(within(list).getByRole('button', { name: 'Actions for ben' }));
    await screen.findByRole('menuitem', { name: 'Sign-in link' });
    expect(screen.queryByRole('menuitem', { name: 'Email a reset link' })).toBeNull();
    await userEvent.keyboard('{Escape}');

    await userEvent.click(screen.getByRole('button', { name: 'Invite' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite people' });
    await userEvent.type(within(dialog).getByLabelText(/Email it to/), 'friend@example.com');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create link' }));
    expect(await screen.findByText(/^Sent to friend@example\.com\./)).toBeInTheDocument();
    expect(state.mailedInvites).toEqual(['friend@example.com']);
  });

  it("shows someone's passkeys and removes a lost one (PL-123)", async () => {
    const { state } = await adminApp('superadmin', '/admin/users');
    const list = await screen.findByRole('list', { name: 'Users' });
    await userEvent.click(within(list).getByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Passkeys (1)' }));
    const dialog = await screen.findByRole('dialog', { name: "sam's passkeys" });
    expect(within(dialog).getByText('Pixel')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove Pixel' }));
    expect(await within(dialog).findByText('No passkeys left.')).toBeInTheDocument();
    expect(state.passkeys).toEqual([]);
  });

  it('changes a server setting and restarts to apply it', async () => {
    const { state } = await adminApp('superadmin', '/admin/sign-in');
    const signIn = await screen.findByRole('region', { name: 'Sign-in' });
    expect(within(signIn).getByText('Default: Invited people')).toBeInTheDocument();
    // The variable's name is a hover or a tap away.
    await userEvent.hover(within(signIn).getByText('Who can join'));
    expect(await screen.findByRole('tooltip', { name: 'REGISTRATION' })).toBeInTheDocument();
    await userEvent.click(within(signIn).getByRole('combobox', { name: 'Who can join' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Anyone' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await within(signIn).findByText('Saved here')).toBeInTheDocument();
    expect(state.page).toEqual({ REGISTRATION: 'open' });
    await userEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    expect(state.restarted).toBe(true);
  });

  it('puts each setting on the page about it, where the backups are (PL-128)', async () => {
    await adminApp('superadmin', '/admin/backups');
    expect(
      await screen.findByRole('region', { name: 'Backups on the server' }),
    ).toBeInTheDocument();
    const schedule = await screen.findByRole('region', { name: 'Backup schedule' });
    // What the environment decides is greyed out, and says which variable it is.
    const kept = within(schedule).getByRole('spinbutton', { name: 'Newest backups kept' });
    expect(kept).toBeDisabled();
    expect(kept).toHaveValue(5);
    expect(
      within(schedule).getByText('SNAPSHOT_KEEP · set by the environment'),
    ).toBeInTheDocument();
  });

  it('keeps what only the environment can set folded up, under General (PL-128)', async () => {
    await adminApp('superadmin', '/admin/settings');
    const environment = await screen.findByRole('region', { name: 'Set in the environment only' });
    expect(within(environment).queryByLabelText('Database connection')).toBeNull();
    await userEvent.click(within(environment).getByRole('button', { expanded: false }));
    expect(await within(environment).findByLabelText('Database connection')).toHaveValue('');
  });

  it('sets log levels and log servers from Logs, each server folded up (PL-128)', async () => {
    await adminApp('superadmin', '/admin/logs');
    await userEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('region', { name: 'Logging' })).toBeInTheDocument();
    const servers = screen.getByRole('region', { name: 'Log servers' });
    const loki = within(servers).getByRole('region', { name: 'Loki' });
    expect(within(loki).getByText('Not set up')).toBeInTheDocument();
    await userEvent.click(within(loki).getByRole('button', { expanded: false }));
    expect(await within(loki).findByLabelText('Loki address')).toBeInTheDocument();
  });

  it("lists the server's own crashes and sends one only when asked (PL-116)", async () => {
    const { state } = await adminApp('superadmin', '/admin/general');
    const crashes = await screen.findByRole('region', { name: 'Server crashes' });
    expect(within(crashes).getByText('NullReferenceException')).toBeInTheDocument();
    expect(state.sentCrashes).toEqual([]);
    await userEvent.click(within(crashes).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(state.sentCrashes).toEqual(['a1b2c3d4']));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Server crashes' })).toBeNull(),
    );
  });

  it('tells the admin once that the server reports, shows the report as it goes, and renews the install id', async () => {
    const { state } = await adminApp('superadmin', '/admin/general');
    const notice = await screen.findByText(/sends an anonymous usage report once a day/);
    const telemetry = screen.getByRole('region', { name: 'Telemetry' });
    expect(telemetry).toHaveTextContent(
      /Not sent yet. The first report goes once this server is a day old./,
    );

    await userEvent.click(within(telemetry).getByRole('button', { name: "See what's sent" }));
    const report = await screen.findByRole('dialog', {
      name: 'The usage report, as it would go now',
    });
    expect(report).toHaveTextContent('"installId": "id-1"');
    expect(report).toHaveTextContent('"users": "2-5"');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await userEvent.click(within(telemetry).getByRole('button', { name: 'New install id' }));
    expect(await within(telemetry).findByRole('status')).toHaveTextContent('a new install id');
    expect(state.telemetry.installId).toBe('id-2');

    await userEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(notice).not.toBeInTheDocument());
    expect(state.telemetry.noticeSeen).toBe(true);
  });

  it('backs up, restores one person or the whole server, and exports', async () => {
    const { state } = await adminApp('superadmin', '/admin/backups');
    const scheduled = await screen.findByRole('region', { name: 'Backups on the server' });
    expect(await within(scheduled).findByText('No backups yet.')).toBeInTheDocument();
    await userEvent.click(within(scheduled).getByRole('button', { name: 'Back up now' }));
    const row = await within(scheduled).findByRole('listitem', {
      name: 'pecklist-20261022-120000.json',
    });
    expect(within(row).getByRole('link', { name: 'Download' })).toHaveAttribute(
      'href',
      '/api/admin/backups/pecklist-20261022-120000.json',
    );
    expect(screen.getByRole('link', { name: 'Download the whole server' })).toHaveAttribute(
      'href',
      '/api/admin/export',
    );

    // One person from a whole-server backup needs a name.
    await userEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    let dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    expect(
      await within(dialog).findByText('say whose data to restore from this server backup'),
    ).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Whose data'), 'sam');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    expect(
      await screen.findByText(/sam is back as the backup had them: 12 things restored, 1 removed/),
    ).toBeInTheDocument();

    // The whole server.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByLabelText('The whole server'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    expect(
      await screen.findByText(/The server is restarting to restore the backup/),
    ).toBeInTheDocument();
    expect(state.restores.map((each) => each.username)).toEqual([null, 'sam', 'everyone']);
  });

  it('offers a plain admin no whole-server backups', async () => {
    const { state } = await adminApp('admin', '/admin/backups', {
      prepare: (admin) => {
        admin.signInLocked = true;
      },
    });
    const scheduled = await screen.findByRole('region', { name: 'Backups on the server' });
    await userEvent.click(within(scheduled).getByRole('button', { name: 'Back up now' }));
    const row = await within(scheduled).findByRole('listitem', {
      name: 'pecklist-20261022-120000.json',
    });
    expect(within(row).queryByRole('link', { name: 'Download' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Download the whole server' }),
    ).not.toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).queryByRole('radio', { name: 'The whole server' }),
    ).not.toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Whose data'), 'sam');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(state.restores).toHaveLength(1));
  });

  it('sends a test email and says what the mail server answered (PL-122)', async () => {
    await adminApp('admin', '/admin/email');
    const email = await screen.findByRole('region', { name: 'Email' });
    const to = within(email).getByLabelText('Send a test to');
    await userEvent.type(to, 'ben@example.com');
    await userEvent.click(within(email).getByRole('button', { name: 'Send test email' }));
    expect(await within(email).findByText(/^Sent to ben@example.com/)).toBeInTheDocument();
    await userEvent.clear(to);
    await userEvent.type(to, 'ben@elsewhere.test');
    await userEvent.click(within(email).getByRole('button', { name: 'Send test email' }));
    expect(
      await within(email).findByText('The mail server said no: 550 relay denied'),
    ).toBeInTheDocument();
  });

  it('saves email settings typed but not saved before sending the test (PL-122)', async () => {
    const { state } = await adminApp('admin', '/admin/email');
    const email = await screen.findByRole('region', { name: 'Email' });
    await userEvent.type(within(email).getByLabelText('Port'), '2525');
    await userEvent.type(within(email).getByLabelText('Send a test to'), 'ben@example.com');
    await userEvent.click(within(email).getByRole('button', { name: 'Save and send test email' }));
    expect(await within(email).findByText(/^Sent to ben@example.com/)).toBeInTheDocument();
    expect(state.page.SMTP_PORT).toBe('2525');
    // Saved: nothing left to save, and the button says plain "Send" again.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(email).getByRole('button', { name: 'Send test email' })).toBeInTheDocument();
  });

  it('greys out what a picked mail provider fills in, showing its values (PL-122)', async () => {
    const { state } = await adminApp('admin', '/admin/email');
    const email = await screen.findByRole('region', { name: 'Email' });
    const port = within(email).getByLabelText('Port');
    await userEvent.type(port, '2525');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(state.page.SMTP_PORT).toBe('2525'));

    await userEvent.click(within(email).getByRole('combobox', { name: 'Provider' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Gmail' }));
    expect(within(email).getByLabelText('Mail server (SMTP host)')).toBeDisabled();
    expect(within(email).getByLabelText('Mail server (SMTP host)')).toHaveValue('smtp.gmail.com');
    expect(within(email).getByLabelText('Port')).toBeDisabled();
    expect(within(email).getByLabelText('Port')).toHaveValue(587);
    expect(within(email).getByText('SMTP_PORT · set by Gmail')).toBeInTheDocument();
    // The port saved here would win over Gmail's, so saving clears it.
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(state.page.SMTP_PROVIDER).toBe('gmail'));
    expect(state.page.SMTP_PORT).toBe('');

    // Amazon SES only suggests its host (the region varies).
    await userEvent.click(within(email).getByRole('combobox', { name: 'Provider' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Amazon SES' }));
    const host = within(email).getByLabelText('Mail server (SMTP host)');
    expect(host).toBeEnabled();
    expect(host).toHaveAttribute('placeholder', 'email-smtp.us-east-1.amazonaws.com');

    // Back to "Other": the fields open up again.
    await userEvent.click(within(email).getByRole('combobox', { name: 'Provider' }));
    await userEvent.click(
      await screen.findByRole('option', { name: 'Other (set the server below)' }),
    );
    expect(within(email).getByLabelText('Port')).toBeEnabled();
  });

  it('shows a plain admin the sign-in settings locked to super admins', async () => {
    await adminApp('admin', '/admin/sign-in', {
      prepare: (admin) => {
        admin.signInLocked = true;
      },
    });
    const signIn = await screen.findByRole('region', { name: 'Sign-in' });
    expect(
      within(signIn).getByText('Default: Invited people · super admins only'),
    ).toBeInTheDocument();
    expect(within(signIn).getByRole('combobox', { name: 'Who can join' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('names the provider role lease setting and says what it does (S10)', async () => {
    await adminApp('superadmin', '/admin/sign-in');
    const signIn = await screen.findByRole('region', { name: 'Sign-in' });
    expect(within(signIn).getByText('Provider roles expire after (days)')).toBeInTheDocument();
    expect(
      within(signIn).getByText(
        "A role from a provider's groups lasts this long without a sign-in through that provider. 0 keeps it forever.",
      ),
    ).toBeInTheDocument();
    expect(within(signIn).queryByText('ROLE_MAP_RENEW_DAYS')).toBeNull();
  });

  it('links a provider account by hand, to a person or from a waiting sign-in', async () => {
    const { state } = await adminApp('superadmin');
    const list = await screen.findByRole('list', { name: 'Users' });
    const sam = await within(list).findByRole('listitem', { name: 'sam' });
    await userEvent.click(within(sam).getByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Link a provider account' }));
    let dialog = await screen.findByRole('dialog', { name: 'Link a provider account to sam' });
    await userEvent.type(within(dialog).getByLabelText(/Subject/), 'someone-elses');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    expect(
      await within(dialog).findByText('That provider account is linked to someone else.'),
    ).toBeInTheDocument();
    await userEvent.clear(within(dialog).getByLabelText(/Subject/));
    await userEvent.type(within(dialog).getByLabelText(/Subject/), 'sam-at-pocket');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    expect(await screen.findByText('Linked to sam.')).toBeInTheDocument();
    expect(state.linked).toEqual(['U2:pocket:sam-at-pocket']);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByRole('link', { name: 'Sign-in' }));
    const waiting = await screen.findByRole('region', { name: 'Waiting to be let in' });
    await userEvent.click(
      await within(waiting).findByRole('button', { name: 'Link to an account' }),
    );
    dialog = await screen.findByRole('dialog', { name: 'Link kim to an existing account' });
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Person' }));
    await userEvent.click(await screen.findByRole('option', { name: 'sam' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(state.linked).toContain('U2:pocket:kim-sub'));
  });

  it('deletes an account after offering the hand-over, and restores it within the grace period', async () => {
    const { state } = await adminApp('superadmin');
    const list = await screen.findByRole('list', { name: 'Users' });
    const sam = await within(list).findByRole('listitem', { name: 'sam' });
    await userEvent.click(within(sam).getByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete account' }));
    const dialog = await screen.findByRole('dialog', { name: "Delete sam's account?" });
    expect(
      await within(dialog).findByText(/owns 2 lists or groups shared with others/),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Hand over first' })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(state.deleted).toEqual(['U2']);
    expect(await within(list).findByText(/Deleted, removed for good/)).toBeInTheDocument();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(within(sam).getByRole('button', { name: 'Actions for sam' }));
    expect(screen.queryByRole('menuitem', { name: 'Delete account' })).toBeNull();
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Restore account' }));
    await waitFor(() => expect(within(list).queryByText(/Deleted, removed for good/)).toBeNull());
  });

  it('restores a deleted account, or deletes it for good now, from its row', async () => {
    const { state } = await adminApp('superadmin');
    const list = await screen.findByRole('list', { name: 'Users' });
    const sam = await within(list).findByRole('listitem', { name: 'sam' });
    expect(within(sam).queryByRole('button', { name: 'Delete now' })).toBeNull();
    await userEvent.click(within(sam).getByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete account' }));
    const dialog = await screen.findByRole('dialog', { name: "Delete sam's account?" });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await userEvent.click(await within(sam).findByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(within(list).queryByText(/Deleted, removed for good/)).toBeNull());
    expect(within(sam).queryByRole('button', { name: 'Restore' })).toBeNull();

    await userEvent.click(within(sam).getByRole('button', { name: 'Actions for sam' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete account' }));
    const again = await screen.findByRole('dialog', { name: "Delete sam's account?" });
    await userEvent.click(within(again).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(await within(sam).findByRole('button', { name: 'Delete now' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete sam for good now?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete now' }));
    await waitFor(() => expect(within(list).queryByRole('listitem', { name: 'sam' })).toBeNull());
    expect(await screen.findByText('sam is deleted for good.')).toBeInTheDocument();
    expect(state.users.map((each) => each.username)).toEqual(['ben']);
  });

  it('shows the groups each user is in, server groups and the ones people made', async () => {
    await adminApp('superadmin', '/admin', {
      prepare: (state) => {
        state.users = state.users.map((each) =>
          each.username === 'sam'
            ? { ...each, groups: ['G1'], peopleGroups: ['Game night'] }
            : each,
        );
        state.groups = [
          {
            id: 'G1',
            name: 'Household',
            offeredForSharing: true,
            createdAt: '2026-10-22T08:00:00Z',
            members: [{ accountId: 'U2', sources: ['manual'] }],
          },
        ];
      },
    });
    const list = await screen.findByRole('list', { name: 'Users' });
    const sam = await within(list).findByRole('listitem', { name: 'sam' });
    expect(await within(sam).findByText('Groups: Household, Game night')).toBeInTheDocument();
    const ben = within(list).getByRole('listitem', { name: 'ben' });
    expect(within(ben).queryByText(/^Groups:/)).toBeNull();
  });

  it('walks a new server through setup: address, a provider, who can join, then a restart', async () => {
    const { state } = await adminApp('superadmin', '/admin', {
      setupDone: false,
      path: '/admin/setup',
    });
    const wizard = await screen.findByRole('region', { name: 'Set up your server' });
    expect(within(wizard).getByText('Step 1 of 3: Public address')).toBeInTheDocument();
    const address = within(wizard).getByLabelText('Public address');
    await userEvent.clear(address);
    await userEvent.type(address, 'https://tasks.example.com');
    await userEvent.click(within(wizard).getByRole('button', { name: 'Next' }));

    expect(
      await within(wizard).findByText('Step 2 of 3: Sign-in with a provider'),
    ).toBeInTheDocument();
    expect(within(wizard).getByRole('button', { name: 'Next' })).toBeDisabled();
    await userEvent.type(
      within(wizard).getByLabelText('Provider name on the sign-in button'),
      'Pocket ID',
    );
    await userEvent.type(within(wizard).getByLabelText('Issuer address'), 'https://id.example.com');
    await userEvent.type(within(wizard).getByLabelText('Client ID'), 'pecklist');
    expect(
      within(wizard).getByText(
        'Register this callback address with the provider: https://tasks.example.com/auth/oidc/pocket-id/callback',
      ),
    ).toBeInTheDocument();
    await userEvent.click(within(wizard).getByRole('button', { name: 'Next' }));

    expect(await within(wizard).findByText('Step 3 of 3: Who can join')).toBeInTheDocument();
    await userEvent.click(within(wizard).getByLabelText(/^Closed/));
    await userEvent.click(within(wizard).getByRole('button', { name: 'Finish' }));

    expect(await screen.findByText('Your server is set up')).toBeInTheDocument();
    expect(state.page).toEqual({
      PUBLIC_URL: 'https://tasks.example.com',
      OIDC_PROVIDERS: 'pocket-id',
      OIDC_POCKET_ID_AUTHORITY: 'https://id.example.com',
      OIDC_POCKET_ID_CLIENT_ID: 'pecklist',
      OIDC_POCKET_ID_DISPLAY_NAME: 'Pocket ID',
      OIDC_POCKET_ID_AUTO_CREATE: 'true',
      REGISTRATION: 'closed',
    });
    expect(state.setupDone).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    expect(state.restarted).toBe(true);
  });

  it('offers setup on the admin page until it is dismissed, and a set-up server skips the wizard', async () => {
    const { state } = await adminApp('admin', '/admin', { setupDone: false });
    expect(await screen.findByText('Finish setting up this server')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Finish setting up this server')).toBeNull();
    expect(state.setupDone).toBe(true);
  });

  it('shows server totals, closed tasks per month and a sortable row per person', async () => {
    await adminApp('superadmin', '/admin/stats');
    const totals = await screen.findByRole('region', { name: 'Server totals' });
    expect(within(totals).getByRole('group', { name: 'Open tasks' })).toHaveTextContent('12');
    expect(within(totals).getByRole('group', { name: 'Storage' })).toHaveTextContent('3.0 MB');
    expect(screen.getByText('Months in Europe/Berlin time')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem', { name: /closed$/ }).length).toBe(12);

    const table = screen.getByRole('table', { name: 'By person' });
    const names = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0]?.textContent);
    // Most open tasks first.
    expect(names()).toEqual(['ben', 'sam']);
    await userEvent.click(within(table).getByRole('button', { name: 'Closed tasks' }));
    expect(names()).toEqual(['sam', 'ben']);
    await userEvent.click(within(table).getByRole('button', { name: 'Closed tasks' }));
    expect(names()).toEqual(['ben', 'sam']);
    expect(within(table).getAllByRole('row')[2]).toHaveTextContent('Not lately');

    await userEvent.click(within(table).getByRole('cell', { name: 'sam' }));
    expect(screen.getByRole('list', { name: 'Closed per month by sam' })).toBeInTheDocument();
  });

  it('shows what people did, filters it, opens an entry and lists requests', async () => {
    const { auditQueries } = await adminApp('superadmin', '/admin/logs');
    const events = await screen.findByRole('list', { name: 'Events' });
    expect(
      await within(events).findByRole('listitem', { name: "ben changed sam's role" }),
    ).toHaveTextContent('role admin');
    const failed = within(events).getByRole('listitem', { name: 'sam signed in' });
    expect(failed).toHaveTextContent('sam signed in · Failed');
    expect(failed).toHaveTextContent('203.0.113.9 · Firefox on Windows');

    await userEvent.click(screen.getByRole('combobox', { name: 'Outcome' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Failed' }));
    await waitFor(() => expect(within(events).getAllByRole('listitem')).toHaveLength(1));
    expect(auditQueries.at(-1)).toMatchObject({ kind: 'event', outcome: 'failed' });
    expect(screen.getByRole('link', { name: 'Download CSV' })).toHaveAttribute(
      'href',
      '/api/admin/audit.csv?kind=event&outcome=failed',
    );
    await userEvent.click(within(events).getByRole('button', { name: /sam signed in/ }));
    expect(within(events).getByText('Request id')).toBeInTheDocument();
    expect(within(events).getByText('auth.sign-in')).toBeInTheDocument();

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search' }), 'nobody');
    expect(await within(events).findByText('Nothing here.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Requests' }));
    const requests = await screen.findByRole('list', { name: 'Requests' });
    expect(
      await within(requests).findByRole('listitem', { name: 'POST /api/sync 200' }),
    ).toHaveTextContent('ben · 23 ms');
  });

  it('shows where logs go, which output is failing, and offers the debug dump', async () => {
    await adminApp('superadmin', '/admin/logs');
    await userEvent.click(await screen.findByRole('button', { name: 'Outputs' }));
    const outputs = await screen.findByRole('region', { name: 'Where logs go' });
    expect(await within(outputs).findByText('Writing information and above.')).toBeInTheDocument();
    expect(within(outputs).getByRole('listitem', { name: 'Console' })).toHaveTextContent(
      'Keeping up · 120 sent, 0 dropped',
    );
    const loki = within(outputs).getByRole('listitem', { name: 'Loki' });
    expect(loki).toHaveTextContent('Failing · 0 sent, 35 dropped');
    expect(loki).toHaveTextContent('Connection refused (loki:3100)');
    expect(screen.getByRole('link', { name: 'Download debug dump' })).toHaveAttribute(
      'href',
      '/api/admin/debug-dump',
    );
    await userEvent.click(within(outputs).getByRole('button', { name: /Change levels/ }));
    expect(await screen.findByRole('region', { name: 'Logging' })).toBeInTheDocument();
  });

  it('makes a group and fills it', async () => {
    const { state } = await adminApp('superadmin', '/admin/groups');
    await userEvent.click(await screen.findByRole('button', { name: 'New group' }));
    const made = await screen.findByRole('dialog', { name: 'New group' });
    await userEvent.type(within(made).getByLabelText(/Name/), 'Family');
    await userEvent.click(within(made).getByLabelText('Offer for sharing'));
    await userEvent.click(within(made).getByRole('button', { name: 'Save' }));
    const list = await screen.findByRole('list', { name: 'Groups' });
    await userEvent.click(await within(list).findByText('Family'));

    const group = await screen.findByRole('dialog', { name: 'Family' });
    await userEvent.click(within(group).getByLabelText('Add someone'));
    await userEvent.click(await screen.findByRole('option', { name: 'sam' }));
    expect(await within(group).findByText('Added by hand')).toBeInTheDocument();
    expect(state.groups[0]).toMatchObject({
      name: 'Family',
      offeredForSharing: true,
      members: [{ accountId: 'U2' }],
    });
  });

  it('opens a migration window and lets a waiting person in', async () => {
    const { state } = await adminApp('superadmin', '/admin/sign-in');
    const providers = await screen.findByRole('region', { name: 'Identity providers' });
    expect(await within(providers).findByText(/^2 linked/)).toBeInTheDocument();
    await userEvent.click(within(providers).getByRole('button', { name: 'Open migration window' }));
    expect(await within(providers).findByText(/Migration window open until/)).toBeInTheDocument();

    const waiting = screen.getByRole('region', { name: 'Waiting to be let in' });
    await userEvent.click(await within(waiting).findByRole('button', { name: 'Let in' }));
    expect(await within(waiting).findByText('Nobody is waiting.')).toBeInTheDocument();
    expect(state.pending).toEqual([]);

    const linked = await screen.findByRole('region', {
      name: 'Accounts and their provider accounts',
    });
    expect(await within(linked).findByRole('listitem', { name: 'sam' })).toBeInTheDocument();
    await userEvent.click(within(providers).getByRole('button', { name: 'Unbind all' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Unbind all' }),
    );
    expect(await screen.findByText(/No way to sign in now: kim/)).toBeInTheDocument();
    // The account list shows it at once, without a reload (PL-046 follow-up): sam's only link
    // was kim's provider account, so sam goes from the list of linked accounts.
    await waitFor(async () =>
      expect(
        within(
          await screen.findByRole('region', { name: 'Accounts and their provider accounts' }),
        ).queryByRole('listitem', { name: 'sam' }),
      ).toBeNull(),
    );
  });

  it('says so when Unbind all is refused', async () => {
    await adminApp('superadmin', '/admin/sign-in', {
      prepare: (state) => {
        state.unbindRefused = true;
      },
    });
    const providers = await screen.findByRole('region', { name: 'Identity providers' });
    await userEvent.click(await within(providers).findByRole('button', { name: 'Unbind all' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Unbind all' }),
    );
    expect(
      await screen.findByText(
        'Another admin is linked to this provider, so only a super admin can unbind it.',
      ),
    ).toBeInTheDocument();
  });

  it('shows who signs in with which provider account and maps, moves and unlinks them', async () => {
    const { state } = await adminApp('superadmin', '/admin/sign-in');
    const providers = await screen.findByRole('region', { name: 'Identity providers' });
    expect(await within(providers).findByText(/Joins plain users by username/)).toBeInTheDocument();

    const accounts = await screen.findByRole('region', {
      name: 'Accounts and their provider accounts',
    });
    const sam = await within(accounts).findByRole('listitem', { name: 'sam' });
    expect(within(sam).getByText(/Pocket ID: kim/)).toBeInTheDocument();
    // Accounts without one show only when asked.
    expect(within(accounts).queryByRole('listitem', { name: 'ben' })).not.toBeInTheDocument();
    await userEvent.click(
      within(accounts).getByLabelText('Show accounts without a provider account'),
    );
    expect(within(accounts).getByRole('listitem', { name: 'ben' })).toBeInTheDocument();

    // Move kim's provider account to ben: sam has no way in left.
    await userEvent.click(within(sam).getByRole('button', { name: 'Move' }));
    const move = await screen.findByRole('dialog');
    await userEvent.click(within(move).getByLabelText('Signs into'));
    await userEvent.click(await screen.findByRole('option', { name: 'ben' }));
    await userEvent.click(within(move).getByRole('button', { name: 'Move' }));
    expect(await screen.findByText(/sam has no way to sign in now/)).toBeInTheDocument();
    expect(state.identities[0]?.accountId).not.toBe('U2');

    // The settings' mapping is read-only; a new one can be added and removed.
    const mappings = screen.getByRole('region', { name: 'Mappings' });
    const boss = within(mappings).getByRole('listitem', { name: 'Pocket ID: boss → ben' });
    expect(within(boss).getByText('From the server settings')).toBeInTheDocument();
    expect(within(boss).queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    await userEvent.click(within(mappings).getByRole('button', { name: 'Add mapping' }));
    const map = await screen.findByRole('dialog');
    await userEvent.type(within(map).getByLabelText('Username at the provider'), 'Sammy');
    await userEvent.click(within(map).getByLabelText('Signs into'));
    await userEvent.click(await screen.findByRole('option', { name: 'sam' }));
    await userEvent.click(within(map).getByRole('button', { name: 'Save mapping' }));
    const sammy = await within(mappings).findByRole('listitem', { name: 'Pocket ID: sammy → sam' });
    await userEvent.click(within(sammy).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(state.mappings).toHaveLength(1));

    // Unlink, after a confirmation.
    const ben = within(accounts).getByRole('listitem', { name: 'ben' });
    await userEvent.click(within(ben).getByRole('button', { name: 'Unlink' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Unlink' }),
    );
    expect(await screen.findByText('Unlinked.')).toBeInTheDocument();
  });
});

describe('admin: support (PL-112)', () => {
  it('takes a server supporter key, turns away a person key, and can remove it', async () => {
    const admin = await adminApp('superadmin', '/admin/support');
    const page = await screen.findByRole('region', { name: 'Support' });
    expect(within(page).getByRole('link', { name: 'Get a supporter key' })).toHaveAttribute(
      'href',
      'https://pecklist.com/support',
    );

    await userEvent.type(within(page).getByLabelText('Enter your key'), fakeSupporterKey('person'));
    await userEvent.click(within(page).getByRole('button', { name: 'Enter' }));
    expect(
      await within(page).findByText(
        "That's a key for one person. Enter it under Settings > Support PeckList.",
      ),
    ).toBeInTheDocument();

    await userEvent.clear(within(page).getByLabelText('Enter your key'));
    await userEvent.type(within(page).getByLabelText('Enter your key'), fakeSupporterKey('server'));
    await userEvent.click(within(page).getByRole('button', { name: 'Enter' }));
    expect(
      await within(page).findByText(/This server supports PeckList, with a key from/),
    ).toBeInTheDocument();
    expect(admin.state.serverSupporter).toEqual({ purchased: '2026-11-11', kind: 'server' });

    await userEvent.click(within(page).getByRole('button', { name: 'Remove the key' }));
    expect(await within(page).findByLabelText('Enter your key')).toBeInTheDocument();
    expect(admin.state.serverSupporter).toBeNull();
  });

  describe('in the Android app', () => {
    afterEach(() => setNativeShell(null));

    it('the Google Play build takes the key without saying where to buy one', async () => {
      setNativeShell(new FakeShell(9, 'play'));
      await adminApp('superadmin', '/admin/support');
      const page = await screen.findByRole('region', { name: 'Support' });
      expect(within(page).getByLabelText('Enter your key')).toBeInTheDocument();
      await waitFor(() =>
        expect(within(page).queryByRole('link', { name: 'Get a supporter key' })).toBeNull(),
      );
    });

    it('the foss build still links where to buy one', async () => {
      setNativeShell(new FakeShell(9, 'foss'));
      await adminApp('superadmin', '/admin/support');
      const page = await screen.findByRole('region', { name: 'Support' });
      expect(within(page).getByRole('link', { name: 'Get a supporter key' })).toBeInTheDocument();
    });
  });
});
