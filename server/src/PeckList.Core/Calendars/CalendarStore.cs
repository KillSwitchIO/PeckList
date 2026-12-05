using PeckList.Core.Accounts;

namespace PeckList.Core.Calendars;

/// <summary>How a calendar is used in PeckList (spec: PL-134, Settings &gt; Calendars).</summary>
public static class CalendarModes
{
    /// <summary>Not used.</summary>
    public const string Off = "off";

    /// <summary>Its events show beside tasks, editable, ticking hides.</summary>
    public const string Show = "show";

    /// <summary>Synced both ways with a tag.</summary>
    public const string Sync = "sync";

    /// <summary>Whether <paramref name="mode"/> is one of the three.</summary>
    public static bool IsMode(string? mode) => mode is Off or Show or Sync;
}

/// <summary>A connected calendar account of one person.</summary>
/// <param name="AccountId">The PeckList person it belongs to.</param>
/// <param name="Provider">The provider's <see cref="ICalendarProvider.Kind"/>.</param>
/// <param name="Name">What Settings shows (the username, or the Google address).</param>
/// <param name="Secret">The app password or token, encrypted by <see cref="ICalendarSecrets"/>. Never leaves the server.</param>
/// <param name="Status"><c>ok</c>, <c>auth_failed</c> (stopped until the person reconnects) or <c>error</c>.</param>
/// <param name="Problem">The last problem's snake_case code, or null.</param>
public sealed record CalendarAccount(
    string Id,
    string AccountId,
    string Provider,
    string Name,
    string ServerUrl,
    string? Username,
    string Secret,
    string Status,
    string? Problem,
    DateTimeOffset CreatedAt)
{
    /// <summary>Status of an account that works.</summary>
    public const string Ok = "ok";

    /// <summary>Status of an account whose password or token the service refused.</summary>
    public const string AuthFailed = "auth_failed";

    /// <summary>The secret stays out of logs and test output.</summary>
    public override string ToString() => $"CalendarAccount {{ Id = {Id}, AccountId = {AccountId}, Provider = {Provider}, Status = {Status} }}";
}

/// <summary>One calendar of a connected account, and how this person uses it.</summary>
/// <param name="AccountId">The PeckList person (the account's), kept here so a person's links read in one query.</param>
/// <param name="RemoteId">The provider's calendar id.</param>
/// <param name="Mode">One of <see cref="CalendarModes"/>.</param>
/// <param name="TagId">Sync mode: the tag that decides what syncs.</param>
/// <param name="ListId">Sync mode: the list new tasks from the calendar land in; null for the inbox.</param>
/// <param name="SyncToken">The provider's token after the last run; null asks for a full listing.</param>
/// <param name="TaskCursor">The entity-store seq the last run read the person's changes up to.</param>
/// <param name="Channel">An open push channel (Google), with the hash of its token.</param>
/// <param name="Failures">Runs failed in a row; the next waits longer.</param>
/// <param name="NextAttempt">No run before this after a failure.</param>
/// <param name="PausedAt">When runs stopped, by the person or the delete guard; null while it runs.</param>
/// <param name="PauseReason">One of <see cref="CalendarPause"/>.</param>
/// <param name="PauseDetail">The delete guard's count (<see cref="CalendarGuard"/> as JSON).</param>
/// <param name="AllowDeletes">Allow once: the next run deletes past the guard, and uses it up.</param>
/// <param name="ItemsTagId">
/// The tag the link's items were made with, kept while the link is Off: Sync again with this tag goes
/// on from them (PL-134 F17), any other use starts over.
/// </param>
public sealed record CalendarLink(
    string Id,
    string CalendarAccountId,
    string AccountId,
    string RemoteId,
    string Name,
    string? Color,
    bool ReadOnly,
    string Mode,
    string? TagId,
    string? ListId,
    bool MadeByPeckList,
    string? SyncToken,
    long TaskCursor,
    PushChannel? Channel,
    string? ChannelTokenHash,
    DateTimeOffset? SyncedAt,
    string? Problem,
    int Failures,
    DateTimeOffset? NextAttempt,
    DateTimeOffset? PausedAt = null,
    string? PauseReason = null,
    string? PauseDetail = null,
    bool AllowDeletes = false,
    string? ItemsTagId = null);

/// <summary>Why a link is paused.</summary>
public static class CalendarPause
{
    /// <summary>The person paused it.</summary>
    public const string Person = "person";

    /// <summary>A run would have deleted more than <see cref="CalendarGuard.Limit"/> on one side, and wrote nothing.</summary>
    public const string DeleteGuard = "delete_guard";

    /// <summary>
    /// The calendar answered that it is gone (deleted outside PeckList): runs stop rather than fail
    /// every pass, and the person removes the link (or resumes, if it comes back).
    /// </summary>
    public const string Gone = "calendar_gone";
}

/// <summary>
/// What the delete guard stopped (spec: Safety nets): how many events and tasks the run would have
/// deleted, and up to <see cref="MostIds"/> of each for Review.
/// </summary>
public sealed record CalendarGuard(int Events, int Tasks, IReadOnlyList<string> TaskIds, IReadOnlyList<string> EventIds)
{
    /// <summary>More than this many deletes on either side in one run pauses the link.</summary>
    public const int Limit = 20;

    /// <summary>The most ids of each side kept for Review.</summary>
    public const int MostIds = 200;
}

/// <summary>
/// A mark on one task or event of a link: what makes it more than plain synced (spec: Sync Manager).
/// </summary>
/// <param name="Kind"><see cref="CalendarMarks.Task"/> or <see cref="CalendarMarks.Event"/>.</param>
/// <param name="SubjectId">The task id or the provider's event id.</param>
/// <param name="Mark">One of the marks in <see cref="CalendarMarks"/>.</param>
/// <param name="Reason">For <see cref="CalendarMarks.Attention"/>, why.</param>
/// <param name="DataJson">What else the mark needs: the event picked or unpaired, the candidates, the refusal's code.</param>
public sealed record CalendarMark(
    string LinkId,
    string Kind,
    string SubjectId,
    string Mark,
    string? Reason,
    string? DataJson,
    DateTimeOffset UpdatedAt);

/// <summary>A mark to remove: only as old as <see cref="UpdatedAt"/>, so a request made again during a run stays.</summary>
public sealed record CalendarMarkKey(string Kind, string SubjectId, string Mark, DateTimeOffset UpdatedAt);

/// <summary>The marks and their kinds.</summary>
public static class CalendarMarks
{
    public const string Task = "task";
    public const string Event = "event";

    /// <summary>Standing (task): no event made, none deleted, no pairing by marker. A pair it had is remembered.</summary>
    public const string LeftOut = "left_out";

    /// <summary>Standing (event): never imported.</summary>
    public const string Skipped = "skipped";

    /// <summary>Request (event): make a task of it on the next run, skipped or not.</summary>
    public const string Import = "import";

    /// <summary>Request (task): send it again on the next run.</summary>
    public const string Retry = "retry";

    /// <summary>Request (task): pair with the event in the data (F14), if it still carries the task's marker.</summary>
    public const string Pair = "pair";

    /// <summary>Request (task): forget the pair with the event in the data, which stays the calendar's.</summary>
    public const string Unpair = "unpair";

    /// <summary>Request (task): its event's delete is the person's own, so the delete guard doesn't count it.</summary>
    public const string AllowDelete = "allow_delete";

    /// <summary>Written by runs (task): it needs the person, see the reasons.</summary>
    public const string Attention = "attention";

    /// <summary>Attention: the calendar refused the write (data: the code).</summary>
    public const string Refused = "refused";

    /// <summary>Attention: the calendar can't hold the task's repeat.</summary>
    public const string RepeatUnsupported = "repeat_unsupported";

    /// <summary>Attention: two or more events carry the task's marker and none is surely its own (data: their ids).</summary>
    public const string AmbiguousSeries = "ambiguous_series";

    /// <summary>The marks a run uses up.</summary>
    public static bool IsRequest(string mark) => mark is Import or Retry or Pair or Unpair or AllowDelete;
}

/// <summary>The kinds and actions of history entries.</summary>
public static class CalendarHistoryKinds
{
    /// <summary>Kind and action of a run's entry.</summary>
    public const string Run = "run";

    /// <summary>Action of a run the delete guard stopped.</summary>
    public const string Guard = "guard";

    /// <summary>Kind of an action's entry (its action is the action's name).</summary>
    public const string Action = "action";
}

/// <summary>
/// One entry of a link's sync history (spec: Safety nets), kept <see cref="KeptFor"/>. Holds task
/// titles, so it goes with its link and its person.
/// </summary>
/// <param name="BatchId">Entries of one action across links share it: one line in the history, one Undo.</param>
/// <param name="AccountId">The PeckList person.</param>
/// <param name="Kind"><c>run</c> or <c>action</c>.</param>
/// <param name="Action">For a run, <c>run</c> or <c>guard</c>; for an action, its name.</param>
/// <param name="SummaryJson">The counts and up to 20 titles.</param>
/// <param name="UndoJson">What Undo needs, for an action that can be undone.</param>
public sealed record CalendarHistoryEntry(
    string Id,
    string BatchId,
    string AccountId,
    string LinkId,
    string Kind,
    string Action,
    string SummaryJson,
    string? UndoJson,
    DateTimeOffset CreatedAt)
{
    /// <summary>How long entries are kept.</summary>
    public static readonly TimeSpan KeptFor = TimeSpan.FromDays(30);
}

/// <summary>
/// One event of a linked calendar as the last run left it: the event read (or written), what both
/// sides agreed on, and for a synced one its task.
/// </summary>
/// <param name="TaskId">The paired task; null in show mode, for overrides, and for events another server wrote.</param>
/// <param name="EventJson">The <see cref="RemoteEvent"/>, Raw included (<see cref="CalendarJson"/>).</param>
/// <param name="SnapshotJson">
/// The <see cref="EventData"/> both sides agreed on at the last run. A side whose mapped value differs
/// from it changed since (spec: Conflicts, latest edit wins).
/// </param>
/// <param name="HiddenJson">Show mode: what the person ticked, the whole event or some occurrences.</param>
public sealed record CalendarItem(
    string LinkId,
    string EventId,
    string? TaskId,
    string Etag,
    string EventJson,
    string SnapshotJson,
    string? HiddenJson,
    DateTimeOffset UpdatedAt);

/// <summary>
/// Where calendar accounts, links and items are kept (PL-134). Server-side only: not workspace entities,
/// so never in exports or workspace snapshots, and left out of backups. Every adapter passes the store
/// contract in PeckList.Storage.Tests.
/// </summary>
public interface ICalendarStore
{
    /// <summary>A person's connected accounts, oldest first.</summary>
    Task<IReadOnlyList<CalendarAccount>> AccountsAsync(string accountId, CancellationToken cancellation = default);

    /// <summary>One account by id, or null.</summary>
    Task<CalendarAccount?> AccountAsync(string id, CancellationToken cancellation = default);

    /// <summary>Add or replace an account.</summary>
    Task SaveAccountAsync(CalendarAccount account, CancellationToken cancellation = default);

    /// <summary>
    /// A run's verdict on an account (stopped for a refused sign-in, or well again), only while the
    /// account is there: never adds one. False when it is gone (disconnected during the run).
    /// </summary>
    Task<bool> UpdateAccountStatusAsync(string id, string status, string? problem, CancellationToken cancellation = default);

    /// <summary>A refreshed secret (already encrypted), only while the account is there: never adds one.</summary>
    Task<bool> UpdateAccountSecretAsync(string id, string secret, CancellationToken cancellation = default);

    /// <summary>Remove an account with its links and their items.</summary>
    Task DeleteAccountAsync(string id, CancellationToken cancellation = default);

    /// <summary>A person's links, every mode.</summary>
    Task<IReadOnlyList<CalendarLink>> LinksAsync(string accountId, CancellationToken cancellation = default);

    /// <summary>Every link in use (show or sync) on the server, for the background runs.</summary>
    Task<IReadOnlyList<CalendarLink>> ActiveLinksAsync(CancellationToken cancellation = default);

    /// <summary>One link by id, or null.</summary>
    Task<CalendarLink?> LinkAsync(string id, CancellationToken cancellation = default);

    /// <summary>The link holding the push channel with this id, or null (a Google push names only its channel).</summary>
    Task<CalendarLink?> LinkByChannelAsync(string channelId, CancellationToken cancellation = default);

    /// <summary>Add or replace a link.</summary>
    Task SaveLinkAsync(CalendarLink link, CancellationToken cancellation = default);

    /// <summary>
    /// A new use chosen in Settings: mode, tag, list and the kept tag. With <paramref name="restart"/>,
    /// also the token, cursor and last sync cleared, the pause and Allow once cleared, and the problem,
    /// failures and next attempt as given. Without, the pause, Allow once and run state are left as
    /// they are: a change made while a run goes never writes back what it read (Dev 1 D2).
    /// </summary>
    /// <remarks>
    /// A restart also clears the items and marks, and <paramref name="choices"/> (the review's left-out
    /// tasks and skipped events) are written after, all in one transaction: a run starting meanwhile
    /// sees the old use or the new one with its choices, never the new one without them (Dev 1 1b E4).
    /// </remarks>
    Task SetUseAsync(CalendarLink link, bool restart, IReadOnlyList<CalendarMark>? choices = null, CancellationToken cancellation = default);

    /// <summary>Every link, anyone's and in any mode, to the calendar with this provider id.</summary>
    Task<IReadOnlyList<CalendarLink>> LinksOnCalendarAsync(string remoteId, CancellationToken cancellation = default);

    /// <summary>
    /// A run's record on its link: the sync token, task cursor, sync time, problem, failures and next
    /// try of <paramref name="link"/>, written only while the stored link is still there with the mode
    /// and tag the run went by (<paramref name="link"/>'s). A run that outlives a disconnect, a deletion
    /// or a change of use (which starts the link over) writes nothing and gets false. Never adds a link,
    /// and never changes what the person chose.
    /// </summary>
    Task<bool> UpdateLinkRunAsync(CalendarLink link, CancellationToken cancellation = default);

    /// <summary>A link's push channel, only while the link is there: never adds one.</summary>
    Task<bool> UpdateLinkChannelAsync(string id, PushChannel? channel, string? channelTokenHash, CancellationToken cancellation = default);

    /// <summary>Remove a link with its items (its calendar is gone from the account).</summary>
    Task DeleteLinkAsync(string id, CancellationToken cancellation = default);

    /// <summary>A link's items.</summary>
    Task<IReadOnlyList<CalendarItem>> ItemsAsync(string linkId, CancellationToken cancellation = default);

    /// <summary>
    /// Add or replace <paramref name="put"/> and remove the items of <paramref name="removed"/> event ids,
    /// in one transaction, only while the link is there: items never outlive their link.
    /// </summary>
    Task SaveItemsAsync(string linkId, IReadOnlyList<CalendarItem> put, IReadOnlyList<string> removed, CancellationToken cancellation = default);

    /// <summary>
    /// A run's items, as <see cref="SaveItemsAsync"/>, only while the stored link is there with the mode
    /// and tag the run went by (<paramref name="link"/>'s); false, and nothing written, when it is not.
    /// </summary>
    Task<bool> SaveRunItemsAsync(CalendarLink link, IReadOnlyList<CalendarItem> put, IReadOnlyList<string> removed, CancellationToken cancellation = default);

    /// <summary>Remove all of a link's items and marks (its tag or mode changed: it starts over).</summary>
    Task ClearItemsAsync(string linkId, CancellationToken cancellation = default);

    /// <summary>Remove everything of a person's (their account is being deleted).</summary>
    Task RemoveUserAsync(string accountId, CancellationToken cancellation = default);

    /// <summary>
    /// Pause a link, only while it is there in the use <paramref name="link"/> has (a run's guard) or
    /// in any use (<paramref name="anyUse"/>, the person's Pause). False when it is gone or was changed.
    /// </summary>
    Task<bool> PauseLinkAsync(CalendarLink link, string reason, string? detail, DateTimeOffset at, bool anyUse = false, CancellationToken cancellation = default);

    /// <summary>Resume a paused link; <paramref name="allowDeletes"/> is Allow once. False when the link is gone.</summary>
    Task<bool> ResumeLinkAsync(string id, bool allowDeletes, CancellationToken cancellation = default);

    /// <summary>A run used Allow once up.</summary>
    Task ClearAllowDeletesAsync(string id, CancellationToken cancellation = default);

    /// <summary>A link's marks.</summary>
    Task<IReadOnlyList<CalendarMark>> MarksAsync(string linkId, CancellationToken cancellation = default);

    /// <summary>
    /// Add or replace <paramref name="put"/> and remove <paramref name="removed"/> (each only as old as
    /// its key says), in one transaction, only while the link is there: marks never outlive their link.
    /// False, and nothing written, when it is gone.
    /// </summary>
    Task<bool> SaveMarksAsync(string linkId, IReadOnlyList<CalendarMark> put, IReadOnlyList<CalendarMarkKey> removed, CancellationToken cancellation = default);

    /// <summary>
    /// A run's items and marks in one transaction, as <see cref="SaveRunItemsAsync"/>: only while the
    /// stored link is there with the mode and tag the run went by.
    /// </summary>
    Task<bool> SaveRunAsync(CalendarLink link, IReadOnlyList<CalendarItem> put, IReadOnlyList<string> removed,
        IReadOnlyList<CalendarMark> marks, IReadOnlyList<CalendarMarkKey> unmarked, CancellationToken cancellation = default);

    /// <summary>Add history entries, only for links that are there.</summary>
    Task AddHistoryAsync(IReadOnlyList<CalendarHistoryEntry> entries, CancellationToken cancellation = default);

    /// <summary>
    /// A person's history, newest first: all their links, or one. <paramref name="before"/> is the
    /// last entry of the page before (its time and id), for the next page.
    /// </summary>
    Task<IReadOnlyList<CalendarHistoryEntry>> HistoryAsync(string accountId, string? linkId, (DateTimeOffset At, string Id)? before, int most,
        CancellationToken cancellation = default);

    /// <summary>A person's entries of one batch (one action across links), oldest first.</summary>
    Task<IReadOnlyList<CalendarHistoryEntry>> HistoryBatchAsync(string accountId, string batchId, CancellationToken cancellation = default);

    /// <summary>
    /// Take a batch's Undo: its entries' undo data cleared, so it is taken once. False when the batch
    /// isn't the person's or has no Undo left (taken already, or never had one).
    /// </summary>
    Task<bool> TakeUndoAsync(string accountId, string batchId, CancellationToken cancellation = default);

    /// <summary>Remove history entries older than <paramref name="before"/>; how many went.</summary>
    Task<int> PurgeHistoryAsync(DateTimeOffset before, CancellationToken cancellation = default);

    /// <summary>
    /// Remove a person's marks and history and keep their accounts and links (they started over: the
    /// history names tasks that are gone, and the marks name them too).
    /// </summary>
    Task ForgetMarksAndHistoryAsync(string accountId, CancellationToken cancellation = default);
}

/// <summary>
/// Encrypts calendar secrets at rest (PL-134, Secrets): the server's settings key, wrapped by
/// <c>CONFIG_KEY</c> when set, so a copy of the database alone opens nothing.
/// </summary>
public interface ICalendarSecrets
{
    /// <summary>The secret as stored.</summary>
    Task<string> ProtectAsync(string secret, CancellationToken cancellation = default);

    /// <summary>The secret back from what was stored.</summary>
    Task<string> UnprotectAsync(string stored, CancellationToken cancellation = default);
}

/// <summary>
/// This server's id on the events it writes (<see cref="EventMarker.Instance"/>), made on first use.
/// Kept with the server's secrets, so a backup restored on the same server pairs its events again.
/// </summary>
public sealed class CalendarInstance(ISecretStore secrets)
{
    /// <summary>The kind it is kept under in the secret store.</summary>
    public const string Kind = "calendar";

    private const string Name = "instance";
    private readonly SemaphoreSlim gate = new(1, 1);
    private string? cached;

    /// <summary>The id, made and kept on first use (two first uses at once make one id).</summary>
    public async Task<string> GetAsync(CancellationToken cancellation = default)
    {
        if (cached is not null) return cached;
        await gate.WaitAsync(cancellation);
        try
        {
            if (cached is not null) return cached;
            var stored = await secrets.GetAsync(Kind, Name, cancellation);
            if (stored is null)
            {
                stored = Ids.NewUlid();
                await secrets.PutAsync(Kind, Name, stored, cancellation);
            }
            return cached = stored;
        }
        finally
        {
            gate.Release();
        }
    }
}
