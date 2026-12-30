import type { UserStats } from './stats.ts';
import type { SyncChange } from '../core/sync.ts';
import type { Snooze } from '../core/reminders.ts';
import type { AdminApi } from './admin.ts';
import type { CalendarsApi } from './calendars.ts';

/** What `/api/info` says about the server. */
export interface ServerInfo {
  name: string;
  version: string;
  schemaVersion: number;
  /** The server's time zone, the default for people who pick none (older servers: absent). */
  timeZone?: string | null;
  /** The largest file the server takes, in megabytes (older servers: absent). */
  attachmentMaxMb?: number | null;
  /** Whether the Android app may sign in through a browser tab (older servers: absent). */
  appSignIn?: boolean;
  /** Set on a demo server (`DEMO_MODE`): when it resets and the accounts anyone may use. */
  demo?: DemoInfo | null;
  /** `CALENDAR_SYNC` is on: Settings offers Calendars and views show events (PL-134; older servers: absent). */
  calendarSync?: boolean;
}

/** A demo server's banner facts (PL-117). */
export interface DemoInfo {
  /** The nightly reset, `HH:mm` in the server's time zone. */
  resetTime: string;
  accounts: { username: string; password: string }[];
  /** How often it resets, in minutes (`DEMO_RESET_EVERY`); 1440 or absent: nightly at resetTime. */
  resetEveryMinutes?: number;
}

/** What became of a file sent to the server. */
/** `later`: the server takes no more from this person for now (its daily allowance); try again later. */
export type UploadOutcome = 'stored' | 'too-large' | 'refused' | 'later';

/** Attached files on the server, by the SHA-256 of their bytes (spec: PL-051). */
export interface FileApi {
  /** Whether the server holds the file already. */
  has(sha256: string): Promise<boolean>;
  upload(sha256: string, file: Blob): Promise<UploadOutcome>;
  /** The file, or null when the server has none this person may see. */
  download(sha256: string): Promise<Blob | null>;
}

/** The signed-in account (`/auth/me`). */
export interface Account {
  id: string;
  username: string;
  role: 'superadmin' | 'admin' | 'user';
  mustChangePassword: boolean;
  authMode: 'local' | 'none';
  /** The identity provider this session came through, if any. */
  provider?: string | null;
  /** Where the server serves that provider's icon (it answers 404 when there is none). */
  providerIcon?: string | null;
  /** The provider has a picture of the person (served at /api/account/provider-picture) */
  hasProviderPicture?: boolean;
  /** Whether passwords work on this server (false with `LOCAL_LOGIN=disabled`; older servers: absent). */
  localLogin?: boolean;
}

export interface SyncRequest {
  schemaVersion: number;
  cursor: number | null;
  changes: SyncChange[];
  /**
   * The server data's epoch this device last saw (audit C6): after a restore the server writes
   * none of these changes and answers with the new epoch, so the device starts over first.
   */
  epoch?: string | null;
  /**
   * The device's own time zone, sent when it changed since this device last said. The server
   * works in it for what it does for the person (reminders, snooze) when they picked no zone.
   */
  zone?: string;
}

/** The server says the user's data changed (another device synced). */
export interface ChangeEvent {
  cursor: number;
  /** The device that made the change, so a device can skip its own. */
  source: string | null;
}

export interface SyncResponse {
  cursor: number;
  changes: SyncChange[];
  more: boolean;
  revoked: string[];
  /** Pushed changes the server refused (the user may not make them). Absent from older servers. */
  rejected?: string[];
  /** The server's copies of refused entities the user may see: they replace the device's own. */
  corrections?: SyncChange[];
  /**
   * Which life of the server's data this is; it changes when a backup is restored over it, and a
   * device then starts over from what the server has. Absent from older servers.
   */
  epoch?: string | null;
  /**
   * Pushed changes the server set aside (malformed, or stamped too far ahead of its clock). It
   * took the rest of the push; the device keeps its copy of these. Absent from older servers.
   */
  invalid?: SyncInvalid[];
  /** The server's time (ISO), so the device can tell when its own clock is off. */
  serverTime?: string | null;
}

/** One pushed change the server set aside, and why. */
export interface SyncInvalid {
  /** Where it was in the push. */
  index: number;
  id: string | null;
  /** `invalid_change` or `clock_drift`. */
  code: string;
  reason: string;
}

/** Ways to sign in on this server (`/auth/providers`). */
export interface SignInOptions {
  /** Identity providers, each with the address that starts its sign-in. */
  providers: {
    name: string;
    displayName: string;
    url: string;
    icon?: string;
    /** A known provider with a button of its own (PL-124): `google`. */
    preset?: string | null;
  }[];
  /** False when the server turns password sign-in off (`LOCAL_LOGIN=disabled`). */
  localLogin: boolean;
  /** Who may make an account: anyone, people with an invite link, or nobody (older servers: closed). */
  registration?: Registration;
  /** The sign-in page offers "Forgot your password?": the server sends reset links (PL-122). */
  passwordReset?: boolean;
  /** The sign-in page offers "Sign in with a passkey" (PL-123). */
  passkeys?: boolean;
}

/** What a person does with crash reports (PL-116): asked each time, always sent, or never. */
export type CrashChoice = 'ask' | 'always' | 'never';

/** Whether the server reports usage at all, and what this person chose (PL-116). */
export interface TelemetryStatus {
  enabled: boolean;
  shareUsage: boolean;
  crashReports: CrashChoice;
  /** The server offers crash reports at all (`CRASH_REPORTS`). */
  crashReportsEnabled?: boolean;
}

/** A crash report as the app sends it, once the person said yes (PL-116). Shown to them in full first. */
export interface CrashReportDraft {
  source: 'web' | 'android';
  version: string;
  kind: string;
  fingerprint: string;
  stack: string;
  device: string[];
}

/** One device's counts since it last reported (PL-116); names off the server's lists are dropped there. */
export interface ClientReport {
  device: string;
  platform: 'tab' | 'pwa' | 'android';
  browser: string;
  os: string;
  screen: 'phone' | 'tablet' | 'desktop';
  theme: 'light' | 'dark';
  language: string;
  features: Record<string, number>;
  errors: Record<string, number>;
  timings: Record<string, number[]>;
  /** The Android app: the permissions reminders need. */
  notify?: 'on' | 'off';
  exact?: 'on' | 'off';
  battery?: 'on' | 'off';
  /** This web app's version, and the Android app's around it (schema 3). */
  web?: string;
  app?: string;
}

/** Usage counts and the person's choices about them (optional: older servers have none). */
export interface TelemetryApi {
  status(): Promise<TelemetryStatus>;
  choose(choice: { shareUsage?: boolean; crashReports?: CrashChoice }): Promise<TelemetryStatus>;
  report(report: ClientReport): Promise<void>;
  /** Send a crash report through the server. */
  crash?(report: CrashReportDraft): Promise<void>;
}

/** A WebAuthn ceremony the server started (PL-123): its id, and the options for the browser as JSON. */
export interface PasskeyCeremony {
  ceremony: string;
  options: Record<string, unknown>;
}

/** A passkey as its owner sees it: never its key. Times are ISO instants. */
export interface PasskeyInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** Synced across the person's devices (a password manager, iCloud Keychain, Google Password Manager). */
  synced: boolean;
}

/** The account's passkeys, whether the server offers them here, and whether there is a password. */
export interface PasskeyList {
  available: boolean;
  password: boolean;
  passkeys: PasskeyInfo[];
  /** Why they are not offered here: turned off, or the address is not secure. Older servers say nothing. */
  why?: 'off' | 'insecure' | null;
  /** Whether this session signed in recently enough to add one. Older servers say nothing, and ask for nothing. */
  recent?: boolean;
}

/** The signed-in person's email (PL-122). `sent` and `problem` answer a change or a resend. */
export interface AccountEmail {
  email: string | null;
  confirmed: boolean;
  /** Whether the server sends email at all (set up, with a public address). */
  mailWorks: boolean;
  sent?: boolean | null;
  problem?: string | null;
}

/** How setting a new password through a reset link went. */
export type ResetOutcome =
  | { kind: 'ok'; username: string }
  | { kind: 'expired' }
  | { kind: 'too-short' }
  | { kind: 'too-long' }
  | { kind: 'too-many' }
  | { kind: 'demo' };

export type Registration = 'open' | 'invite' | 'closed';

export type SignUpOutcome =
  | { kind: 'ok'; account: Account }
  | {
      kind:
        | 'username-taken'
        | 'invalid-username'
        | 'too-short'
        | 'too-long'
        | 'invite-invalid'
        | 'closed'
        | 'too-many'
        /** This address has made as many accounts as the server allows an hour (`SIGNUP_RATE_LIMIT`). */
        | 'signup-limited';
    };

export type LoginOutcome =
  | { kind: 'ok'; account: Account }
  | { kind: 'invalid' }
  | { kind: 'locked'; until: string }
  | { kind: 'too-many' }
  /** Password sign-in is turned off on the server (`LOCAL_LOGIN=disabled`). */
  | { kind: 'disabled' };

export type PasswordOutcome =
  | { kind: 'ok'; account: Account }
  /** `demo-account`: a demo server's pre-made account keeps the password its banner shows. */
  | { kind: 'wrong-password' | 'too-short' | 'too-long' | 'unchanged' | 'demo-account' }
  /** Too many wrong passwords, here or signing in: locked until then (ISO time). */
  | { kind: 'locked'; until: string };

/** Who someone is, before becoming friends (a friend link or a lookup). */
export interface ProfilePreview {
  userId: string;
  username: string;
  displayName: string;
  handle: string;
  avatarColor: string;
  memberSince: string;
  /** The viewer's own link. */
  self: boolean;
  friendship: 'accepted' | 'pending' | null;
  /**
   * What accepting their link does: `befriend`; `ask`, a request, since a friendship between the
   * two ended (audit U5); or `asked`, nothing more, a request is waiting. Older servers send none.
   */
  link?: 'befriend' | 'ask' | 'asked';
}

/** How the signed-in account can sign in (`/api/account/sign-in`). */
export interface SignInMethods {
  password: boolean;
  identities: {
    provider: string;
    displayName: string;
    subject: string;
    email: string | null;
    linkedAt: string;
    lastUsedAt: string;
  }[];
  /** Providers not linked yet, each with the address that starts linking it. */
  canLink: { name: string; displayName: string; url: string }[];
}

/** What a supporter key says (PL-112): when it was bought and whom it covers. Never the key itself. */
export interface SupporterKeyInfo {
  /** The purchase date, `YYYY-MM-DD`. */
  purchased: string;
  kind: 'person' | 'server';
}

/** Your own supporter key and the server's: either one makes you a supporter here. */
export interface SupporterStatus {
  mine: SupporterKeyInfo | null;
  server: SupporterKeyInfo | null;
}

/**
 * Why a key was not taken: not a key at all, not issued by PeckList, or the other kind (a server
 * key entered for one person, or the reverse).
 */
export type SupporterRefusal = 'not-a-key' | 'not-genuine' | 'wrong-kind';

/**
 * What deleting your own account means on this server (`GET /api/account/delete`): the days an
 * admin can still restore it (0: it goes at once), the proof it asks for (the password, or a
 * sign-in in the last 10 minutes for an account without one), whether this session's sign-in is
 * that recent, and why it cannot be done, if it cannot.
 */
export interface AccountDeletion {
  graceDays: number;
  proof: 'password' | 'sign-in';
  signedInRecently: boolean;
  blocked: 'last_super_admin' | 'not_while_impersonating' | 'no_sign_in' | null;
}

/** How deleting your own account went. `removedAt`: when it goes for good (now, with no grace). */
export type AccountDeleteOutcome =
  | { kind: 'deleted'; removedAt: string }
  | { kind: 'wrong-password' }
  /** Too many wrong passwords, here or signing in: locked until then (ISO time). */
  | { kind: 'locked'; until: string }
  | { kind: 'sign-in-again' }
  | { kind: 'last-super-admin' }
  | { kind: 'too-many' }
  /** Already deleted, or gone. */
  | { kind: 'gone' }
  /** Not from here: an admin viewing as them, or a server with no sign-in. */
  | { kind: 'refused' };

/**
 * What starting over asks for on this server (`GET /api/account/start-over`, PL-147): the proof
 * (the password, or a sign-in in the last 10 minutes for an account without one), whether this
 * session's sign-in is that recent, and why it cannot be done, if it cannot.
 */
export interface StartOverInfo {
  proof: 'password' | 'sign-in';
  signedInRecently: boolean;
  blocked: 'not_while_impersonating' | 'no_sign_in' | null;
}

/** How starting over went: how much was erased, and how many shared lists went to someone else. */
export type StartOverOutcome =
  | { kind: 'started-over'; erased: number; handedOn: number }
  | { kind: 'wrong-password' }
  /** Too many wrong passwords, here or signing in: locked until then (ISO time). */
  | { kind: 'locked'; until: string }
  | { kind: 'sign-in-again' }
  | { kind: 'too-many' }
  | { kind: 'gone' }
  /** Not from here: an admin viewing as them, or a server with no sign-in. */
  | { kind: 'refused' };

/** The signed-in user's own account (servers with accounts). */
export interface AccountApi {
  signInMethods(): Promise<SignInMethods>;
  /** `last-way-in` when it is the account's only way to sign in, so it stays. */
  unlink(provider: string, subject: string): Promise<'ok' | 'last-way-in'>;
  /** This account's own numbers, the same as on the admin's stats page. */
  stats(): Promise<UserStats>;
  /** The account's email (optional: older servers keep none). */
  email?(): Promise<AccountEmail>;
  /** Set it, or remove it with `''`; a new one gets a confirmation link. `invalid`: not an email. */
  setEmail?(email: string): Promise<AccountEmail | 'invalid'>;
  /** Send the confirmation link again. */
  resendConfirmation?(): Promise<AccountEmail>;
  /** The account's passkeys (optional: older servers have none). */
  passkeys?(): Promise<PasskeyList>;
  /** Start adding a passkey: the options for `navigator.credentials.create()`. */
  /** `sign-in-again`: the server wants a recent sign-in, or the password confirmed, first. */
  passkeyOptions?(): Promise<PasskeyCeremony | 'sign-in-again'>;
  /** "It is still me": the password again, which makes this session a recent sign-in. */
  confirmPassword?(
    password: string,
  ): Promise<'ok' | 'wrong-password' | 'no-password' | { kind: 'locked'; until: string }>;
  /** Keep the new passkey; `invalid` when the server could not verify it. */
  addPasskey?(
    ceremony: string,
    credential: unknown,
    name: string,
  ): Promise<PasskeyInfo | 'invalid'>;
  renamePasskey?(id: string, name: string): Promise<void>;
  /** `last-way-in` when it is the account's only way to sign in, so it stays. */
  removePasskey?(id: string): Promise<'ok' | 'last-way-in'>;
  /** Do without a password, confirmed with it; `last-way-in` without a passkey or provider. */
  removePassword?(
    current: string,
  ): Promise<'ok' | 'wrong-password' | 'last-way-in' | { kind: 'locked'; until: string }>;
  /** Your supporter key and the server's (optional: older servers have none). */
  supporter?(): Promise<SupporterStatus>;
  /** Enter your own supporter key. */
  enterSupporterKey?(key: string): Promise<SupporterStatus | SupporterRefusal>;
  /** Remove your own supporter key from this server. */
  removeSupporterKey?(): Promise<void>;
  /** What deleting this account means here; null on a server too old to offer it. */
  deletion?(): Promise<AccountDeletion | null>;
  /** Delete this account, with its password when the proof asked for is `password`. */
  deleteAccount?(password?: string): Promise<AccountDeleteOutcome>;
  /** What starting over asks for here; null on a server too old to offer it. */
  startOverInfo?(): Promise<StartOverInfo | null>;
  /** Start over: erase this account's own data and keep the account (PL-147). */
  startOver?(password?: string): Promise<StartOverOutcome>;
}

/** What an API key may do (R-FB-157). */
export type ApiScope =
  'tasks:read' | 'tasks:write' | 'files:read' | 'files:write' | 'notifications' | 'admin';

/** An API key as listed: never its secret. Times are ISO instants. */
export interface ApiKeyInfo {
  id: string;
  name: string;
  scopes: ApiScope[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** A person's own API keys (servers with accounts). */
export interface ApiKeysApi {
  list(): Promise<ApiKeyInfo[]>;
  /** A new key and its token, which is shown once and never again; or why it could not be made. */
  create(input: {
    name: string;
    scopes: ApiScope[];
    expiresAt: string | null;
  }): Promise<{ key: ApiKeyInfo; token: string } | { problem: string }>;
  revoke(id: string): Promise<void>;
}

/** A terminal waiting to be signed in (PL-133): what the /cli page shows before Approve. */
export interface CliSignInRequest {
  userCode: string;
  name: string;
  requestedAt: string;
  address: string | null;
  yourAddress: string | null;
  adminAsked: boolean;
  mayGrantAdmin: boolean;
}

/** Why a code could not be used: none waiting, too many wrong ones, or not this kind of session. */
export type CliSignInProblem = 'not_found' | 'too_many_tries' | 'not_allowed' | 'failed';

/** Signing the command line in (servers with accounts). */
export interface CliSignInApi {
  lookup(code: string): Promise<CliSignInRequest | { problem: CliSignInProblem }>;
  approve(
    code: string,
    admin: boolean,
  ): Promise<{ keyName: string } | { problem: CliSignInProblem }>;
  deny(code: string): Promise<{ problem: CliSignInProblem } | null>;
}

/** Friend links and lookups (servers only). */
/**
 * The server's answer to too many requests in a short time (429, audit S13: lookups and friend
 * links per account), with how many seconds to wait when it says.
 */
export class TooManyRequests extends Error {
  constructor(readonly retryAfterSeconds: number | null) {
    super('too many requests');
    this.name = 'TooManyRequests';
  }
}

/** "Try again in a minute", or in N minutes as the server's Retry-After says. */
export function waitText(error: TooManyRequests, t: (minutes: number) => string): string {
  const seconds = error.retryAfterSeconds;
  return t(seconds === null ? 1 : Math.max(1, Math.ceil(seconds / 60)));
}

/**
 * What opening a friend link did: `accepted`, friends now; `requested`, a request to the link's
 * owner is waiting (after an ended friendship a link only asks).
 */
export type FriendLinkState = 'accepted' | 'requested';

export interface FriendsApi {
  /**
   * This account's friend code and link; `rotate` makes a new one and retires the old. The link
   * is null from a server that has no address to make it from (no PUBLIC_URL on a public name).
   */
  code(rotate?: boolean): Promise<{ code: string; link: string | null }>;
  /** Who a link belongs to, or null for an unknown or retired code. Throws TooManyRequests. */
  preview(code: string): Promise<ProfilePreview | null>;
  /**
   * Accept a link: friends at once, or, after a friendship between the two ended, a request to its
   * owner. Null when the code leads nowhere.
   */
  accept(code: string): Promise<{ friendshipId: string; state: FriendLinkState } | null>;
  /** Someone by exact username or handle, or null. Throws TooManyRequests. */
  lookup(query: string): Promise<ProfilePreview | null>;
}

/** One of my notifications on the server (spec: PL-061): ids only, the app names them. */
export interface ServerNotification {
  id: string;
  kind:
    | 'assigned'
    | 'groupAssigned'
    | 'claimed'
    | 'shared'
    | 'mentioned'
    | 'commented'
    | 'commentEdited'
    | 'reminder';
  /** ISO time */
  at: string;
  actorId: string | null;
  taskId: string | null;
  listId: string | null;
  commentId: string | null;
  read: boolean;
}

export interface NotificationsApi {
  /** My latest notifications, newest first, and how many are unread. */
  list(): Promise<{ items: ServerNotification[]; unread: number }>;
  /** Mark some (null: all) read. */
  read(ids: string[] | null): Promise<void>;
  /** Clear some (null: all). */
  clear(ids: string[] | null): Promise<void>;
}

/**
 * One change to a task (R-FB-105): who changed which field, from what to what (each value the
 * field's JSON; none for notes, which only say they changed). Fields are task fields, or
 * `created`, `deleted` and `restored`.
 */
export interface HistoryEntry {
  id: string;
  /** ISO time */
  at: string;
  actorId: string | null;
  field: string;
  before: string | null;
  after: string | null;
}

/** The newest PeckList release the server knows of (`/api/updates`, R-FB-148). */
export interface UpdateInfo {
  /** Whether the server looks for releases at all (`UPDATE_CHECK`). */
  enabled: boolean;
  /** The server's own version. */
  current: string;
  /** The newest release, or null when none is known (off, offline, or the project not public). */
  latest: string | null;
  releaseUrl: string | null;
}

export interface UpdatesApi {
  /** What the server knows of releases; null from a server too old to say. */
  latest(): Promise<UpdateInfo | null>;
}

/** Task history on the server (R-FB-105). */
export interface HistoryApi {
  /** A task's latest changes, newest first (none for a task I cannot see). */
  task(taskId: string): Promise<HistoryEntry[]>;
}

/** A constant reminder's Dismiss or Snooze, pressed in the app (spec: R-FB-70, audit B3). */
export interface ReminderPress {
  taskId: string;
  /** The reminder's first time (ms since the epoch): its notification tag is "<task>@<first>". */
  first: number;
  action: 'dismiss' | 'snooze';
  /** How long Snooze puts it off (the server's default: ten minutes). */
  minutes?: number;
}

/** A person's own reminder state on the server (optional: older servers keep none). */
export interface RemindersApi {
  /** My snoozes still to come, on tasks still open and mine; empty from an older server. */
  snoozes(): Promise<Snooze[]>;
  /** Dismiss: the repeats stop for me. Snooze: that too, and it comes again for me alone. */
  act(press: ReminderPress): Promise<void>;
}

/** Web Push on the server (spec: PL-061): its key, and this browser's subscription. */
export interface PushApi {
  /** The server's VAPID public key (base64url). */
  key(): Promise<string>;
  /**
   * Save this browser's subscription (`PushSubscription.toJSON()`), with the clock the app shows here
   * on Automatic (schema 22; a server from before ignores it).
   */
  subscribe(subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    clock24?: boolean;
  }): Promise<void>;
  unsubscribe(endpoint: string): Promise<void>;
}

/**
 * Why a request failed: `offline` (no answer), `signed-out` (401), `password-change` (must change
 * the password first), `schema` (the server speaks another schema version), `rejected` (the
 * server refused the data), `server` (anything else).
 */
export class SyncFailure extends Error {
  constructor(
    readonly kind: 'offline' | 'signed-out' | 'password-change' | 'schema' | 'rejected' | 'server',
    message: string,
    readonly serverSchemaVersion?: number,
  ) {
    super(message);
    this.name = 'SyncFailure';
  }
}

/**
 * The server, as the app sees it (adapter: HTTP to the same origin). Every call either answers or
 * throws a `SyncFailure`.
 */
export interface SyncTransport {
  /** The server's info, or null when this origin serves no PeckList server (a static PWA). */
  info(): Promise<ServerInfo | null>;
  /** The signed-in account, or null when not signed in. */
  me(): Promise<Account | null>;
  /** Identity providers and whether the password form shows (optional: older servers have none). */
  /** With `invite`, the providers' addresses carry it, so a new provider account may come in on it. */
  signInOptions?(returnUrl: string, invite?: string): Promise<SignInOptions>;
  login(username: string, password: string): Promise<LoginOutcome>;
  /** Make an account and sign in (optional: older servers have no sign-up). */
  signUp?(username: string, password: string, invite?: string): Promise<SignUpOutcome>;
  /** When an invite link stops working, or null when it already has (used, revoked, expired). */
  checkInvite?(token: string): Promise<{ expires: string } | null>;
  /** Ask for a reset link for a username or email; the answer is the same whoever it is (PL-122). */
  forgotPassword?(login: string): Promise<'sent' | 'unavailable' | 'too-many'>;
  /** Whose password a reset link sets, or null when the link no longer works. */
  checkResetLink?(token: string): Promise<string | null>;
  /** Set a new password through a reset link; every session of the account ends. */
  resetPassword?(token: string, password: string): Promise<ResetOutcome>;
  /** Start signing in with a passkey (PL-123); null when the server does not offer them here. */
  passkeySignInOptions?(): Promise<PasskeyCeremony | null>;
  /** Finish it with what `navigator.credentials.get()` answered. */
  passkeySignIn?(ceremony: string, credential: unknown): Promise<LoginOutcome>;
  /** Adding a passkey from the Android app's browser tab, with the page's token instead of a session. */
  passkeyEnrollOptions?(token: string): Promise<PasskeyCeremony | null>;
  /** Where to go back to (the app) once added; null when the token or the passkey did not work. */
  passkeyEnroll?(
    token: string,
    ceremony: string,
    credential: unknown,
    name: string,
  ): Promise<string | null>;
  /**
   * End the session. A session from a provider set to sign out there too answers with the
   * provider's end-session address, for the browser to go to next.
   */
  logout(): Promise<{ redirect: string } | undefined>;
  changePassword(current: string, next: string): Promise<PasswordOutcome>;
  sync(request: SyncRequest): Promise<SyncResponse>;
  /**
   * Hear about changes as they happen (optional: without it the app syncs on its timer). Returns
   * a function that stops listening. Reconnecting after a drop is the transport's job, until the
   * stream ends for good (a refusal such as a 429, or a proxy's 502 during a deploy): then
   * `onClosed`, and the app opens a new one after its next sync.
   */
  events?(onChange: (change: ChangeEvent) => void, onClosed?: () => void): () => void;
  friends?: FriendsApi;
  /** Notifications (optional: older servers keep none). */
  notifications?: NotificationsApi;
  /** Web Push (optional: older servers send none). */
  push?: PushApi;
  /** Snoozes and reminder presses (audit B3). */
  reminders?: RemindersApi;
  /** Task history (optional: older servers keep none). */
  history?: HistoryApi;
  /** Release check (optional: older servers make none). */
  updates?: UpdatesApi;
  account?: AccountApi;
  /** Usage counts (PL-116). */
  telemetry?: TelemetryApi;
  /** API keys (optional: older servers have none). */
  apiKeys?: ApiKeysApi;
  /** Approving a terminal's sign-in (optional: older servers have none). */
  cliSignIn?: CliSignInApi;
  /** Attached files (optional: older servers keep none). */
  files?: FileApi;
  /** Calendars (PL-134); the routes answer only while the server's `calendarSync` is on. */
  calendars?: CalendarsApi;
  /** Admin actions; the server refuses them for anyone without the permission. */
  admin?: AdminApi;
}
