using System.Globalization;
using System.Security.Claims;
using System.Text;
using System.Text.Json.Nodes;
using PeckList.Core.Calendars;
using PeckList.Core.Sharing;
using PeckList.Core.Storage;
using PeckList.Server.Auth;

namespace PeckList.Server.Calendars;

/// <summary>
/// One row of the sync manager (spec: PL-134, Sync Manager). <see cref="Section"/> is <c>synced</c> (a
/// task of a synced calendar) or <c>calendar</c> (an event only shown, or one the sync skipped).
/// </summary>
/// <param name="Id">The row's id for actions: opaque, naming its calendar and its task or event.</param>
/// <param name="State">
/// Synced rows: <c>synced</c>, <c>waiting</c> (in scope, no event yet: the next run makes it),
/// <c>left_out</c> or <c>attention</c>. Calendar rows: <c>shown</c> or <c>skipped</c>.
/// </param>
/// <param name="Reason">
/// For <c>attention</c>: <c>refused</c>, <c>repeat_unsupported</c> or <c>ambiguous_series</c>. For
/// <c>skipped</c>: <c>skipped</c> (by the person), <c>in_the_past</c>, a <see cref="ForeignReasons"/>
/// reason, <c>other_server</c> (another PeckList server's event), <c>unpaired</c> (PeckList's event
/// left to the calendar) or <c>not_imported</c>.
/// </param>
/// <param name="Date">The task's date, or the event's start, as written (<c>2026-12-04</c> or <c>2026-12-04T09:00</c>).</param>
/// <param name="Candidates">For <c>ambiguous_series</c>: the row ids of the events carrying the task's marker, for Pair again.</param>
/// <param name="EventUrl">
/// The event's page on Google Calendar (an https address on its own hosts, see <see cref="CalendarEventLinks"/>), or
/// null: no event yet, or a CalDAV calendar.
/// </param>
public sealed record CalendarManagerItem(
    string Id, string Section, string LinkId, string Calendar, string? TaskId, string? EventId, string Title, string? TagId, string? ListId,
    string? Date, string State, string? Reason, IReadOnlyList<string>? Candidates = null, string? EventUrl = null);

/// <summary>A page of rows, the cursor of the next (null at the end), and how many rows each state has under the other filters.</summary>
public sealed record CalendarManagerItems(IReadOnlyList<CalendarManagerItem> Items, string? Next, IReadOnlyDictionary<string, int> Counts);

/// <summary>
/// The manager's filter, as <c>GET /manager/items</c> takes it and as a mass action names "Select all"
/// (every row it matches, on the server).
/// </summary>
public sealed record CalendarManagerFilter(
    string? Link = null, string? Tag = null, string? List = null, string? State = null, string? From = null, string? To = null, string? Q = null,
    string? Section = null)
{
    /// <summary>A 400 for a value the filter can't take, else null.</summary>
    internal IResult? Problem()
    {
        if (Section is not (null or "synced" or "calendar")) return CalendarEndpoints.Refuse(400, "invalid_section", "the section is synced or calendar");
        if (State is not null && !CalendarManagerEndpoints.States.Contains(State)) return CalendarEndpoints.Refuse(400, "invalid_state", "no such state");
        if ((From is not null && !CalendarManagerEndpoints.IsDay(From)) || (To is not null && !CalendarManagerEndpoints.IsDay(To)))
        {
            return CalendarEndpoints.Refuse(400, "invalid_range", "from and to are days");
        }
        return null;
    }

    /// <summary>Whether a row matches every part but the state (the counts per state go by the rest).</summary>
    internal bool MatchesBesidesState(CalendarManagerItem row) =>
        (Link is null || row.LinkId == Link)
        && (Section is null || row.Section == Section)
        && (Tag is null || row.TagId == Tag)
        && (List is null || row.ListId == List)
        && (From is null || (row.Date is not null && string.CompareOrdinal(CalendarManagerEndpoints.Day(row.Date), From) >= 0))
        && (To is null || (row.Date is not null && string.CompareOrdinal(CalendarManagerEndpoints.Day(row.Date), To) <= 0))
        && (string.IsNullOrWhiteSpace(Q) || row.Title.Contains(Q.Trim(), StringComparison.OrdinalIgnoreCase));

    /// <summary>Whether a row matches the whole filter.</summary>
    internal bool Matches(CalendarManagerItem row) => MatchesBesidesState(row) && (State is null || row.State == State);
}

/// <summary>An action on one row: <c>leave_out</c>, <c>include</c>, <c>unpair</c>, <c>retry</c>, <c>pair</c> (with the event's row id), <c>import</c> or <c>skip</c>.</summary>
public sealed record CalendarItemAction(string? Action, string? Id, string? EventId);

/// <summary>
/// The review before syncing (spec: Review before syncing), each list cut at
/// <see cref="CalendarManagerEndpoints.MostReviewed"/> with its whole count beside it. <see cref="Pairs"/>:
/// PeckList's own events that pair with their task; <see cref="Past"/>: events before today, never imported.
/// </summary>
public sealed record CalendarReviewView(
    IReadOnlyList<CalendarReviewTask> Create, int CreateCount, IReadOnlyList<CalendarReviewEvent> Import, int ImportCount,
    IReadOnlyList<CalendarReviewEvent> Skip, int SkipCount, int Pairs, int Past);

/// <summary>One entry of the sync history. <see cref="Summary"/> holds the counts and up to 20 titles.</summary>
public sealed record CalendarHistoryView(
    string Id, string BatchId, string LinkId, string Calendar, string Kind, string Action, JsonNode? Summary, bool CanUndo, DateTimeOffset At);

/// <summary>A page of history, newest first, and the cursor of the next (null at the end).</summary>
public sealed record CalendarHistoryPage(IReadOnlyList<CalendarHistoryView> Entries, string? Next);

/// <summary>
/// The sync manager's server side, part 1a (spec: PL-134, Sync Manager): the rows, actions on one
/// row, pause, resume and Allow once, and the history. All under <c>/api/calendars</c>, 404 while
/// <c>CALENDAR_SYNC</c> is off; each person sees and changes only their own links and tasks they can see.
/// </summary>
public static class CalendarManagerEndpoints
{
    /// <summary>The most rows or entries one page holds.</summary>
    public const int MostPerPage = 500;

    private const int DefaultPerPage = 100;

    /// <summary>The most tasks or events each list of a review holds; its count says how many there are.</summary>
    public const int MostReviewed = 500;

    internal static readonly string[] States = ["synced", "waiting", "left_out", "attention", "shown", "skipped"];

    public static RouteGroupBuilder MapCalendarManager(this RouteGroupBuilder calendars)
    {
        calendars.MapGet("/manager/items", async (string? link, string? tag, string? list, string? state, string? from, string? to, string? q, string? section,
            string? cursor, int? limit, ClaimsPrincipal user, ICalendarStore store, CalendarSync engine, CalendarInstance instance, IEntityStore entities,
            SharingState sharing, TimeProvider time, CancellationToken cancellation) =>
        {
            var filter = new CalendarManagerFilter(link, tag, list, state, from, to, q, section);
            if (filter.Problem() is { } problem) return problem;
            var offset = 0;
            if (cursor is not null && (!int.TryParse(cursor, NumberStyles.None, CultureInfo.InvariantCulture, out offset) || offset < 0))
            {
                return CalendarEndpoints.Refuse(400, "invalid_cursor", "the cursor is the next value of the page before");
            }
            var most = Math.Clamp(limit ?? DefaultPerPage, 1, MostPerPage);
            var userId = user.UserId();
            var rows = await RowsAsync(userId, store, engine, instance, entities, sharing, time, cancellation);
            var filtered = rows.Where(filter.MatchesBesidesState).ToList();
            var counts = States.ToDictionary(each => each, each => filtered.Count(row => row.State == each));
            var shown = filtered.Where(row => state is null || row.State == state)
                .OrderBy(row => row.Date is null ? 1 : 0).ThenBy(row => row.Date, StringComparer.Ordinal)
                .ThenBy(row => row.Title, StringComparer.CurrentCultureIgnoreCase).ThenBy(row => row.Id, StringComparer.Ordinal)
                .ToList();
            var page = shown.Skip(offset).Take(most).ToList();
            var next = offset + page.Count < shown.Count ? (offset + page.Count).ToString(CultureInfo.InvariantCulture) : null;
            return Results.Ok(new CalendarManagerItems(page, next, counts));
        }).Doc<CalendarManagerItems>("The sync manager's rows: synced tasks and calendar-only events, filtered and paged").Refuses(400);

        calendars.MapPost("/manager/items/action", async (CalendarItemAction request, ClaimsPrincipal user, ICalendarStore store, CalendarRuns runs,
            CalendarInstance instance, SharingState sharing, TimeProvider time, CancellationToken cancellation) =>
        {
            var userId = user.UserId();
            if (ReadRowId(request.Id) is not { } row) return Results.NotFound();
            if (await store.LinkAsync(row.LinkId, cancellation) is not { Mode: CalendarModes.Sync } link || link.AccountId != userId) return Results.NotFound();
            var now = time.GetUtcNow();
            var items = await store.ItemsAsync(link.Id, cancellation);
            var marks = await store.MarksAsync(link.Id, cancellation);
            CalendarMark Mark(string kind, string mark, JsonObject? data = null) =>
                new(link.Id, kind, row.Subject, mark, null, data?.ToJsonString(), now);
            CalendarMarkKey Drop(string kind, string mark) => new(kind, row.Subject, mark, now);
            List<CalendarMark> put = [];
            List<CalendarMarkKey> removed = [];
            var queue = true;
            if (row.Kind == CalendarMarks.Task)
            {
                // Only a task the person can see: their marks never name anyone else's.
                if (!sharing.Index.Viewers(row.Subject).Contains(userId)) return Results.NotFound();
                var paired = items.FirstOrDefault(each => each.TaskId == row.Subject);
                var leftOut = marks.Any(each => each.Kind == CalendarMarks.Task && each.SubjectId == row.Subject && each.Mark == CalendarMarks.LeftOut);
                switch (request.Action)
                {
                    case "leave_out":
                        put.Add(Mark(CalendarMarks.Task, CalendarMarks.LeftOut));
                        removed.AddRange([Drop(CalendarMarks.Task, CalendarMarks.Attention), Drop(CalendarMarks.Task, CalendarMarks.Retry),
                            Drop(CalendarMarks.Task, CalendarMarks.Pair)]);
                        // Nothing to write anywhere: the next run passes it by.
                        queue = false;
                        break;
                    case "include":
                        // Paired before: the remembered pair merges again. Unpaired: a new event.
                        removed.Add(Drop(CalendarMarks.Task, CalendarMarks.LeftOut));
                        put.Add(Mark(CalendarMarks.Task, CalendarMarks.Retry));
                        break;
                    case "unpair":
                        if (paired is null) return CalendarEndpoints.Refuse(409, "not_paired", "the task has no event on this calendar");
                        // The event stays the calendar's, and the task is left out, so its next edit doesn't
                        // make a second event beside it; Include makes a new one.
                        put.Add(Mark(CalendarMarks.Task, CalendarMarks.LeftOut));
                        put.Add(Mark(CalendarMarks.Task, CalendarMarks.Unpair, new JsonObject { ["eventId"] = paired.EventId }));
                        removed.Add(Drop(CalendarMarks.Task, CalendarMarks.Attention));
                        break;
                    case "retry":
                        put.Add(Mark(CalendarMarks.Task, CalendarMarks.Retry));
                        break;
                    case "pair" when leftOut:
                        // The engine pairs no left-out task: say so rather than drop the pick (Dev 1 nit).
                        return CalendarEndpoints.Refuse(409, "left_out", "include the task first");
                    case "pair":
                        if (ReadRowId(request.EventId) is not { Kind: CalendarMarks.Event } chosen || chosen.LinkId != link.Id) return CalendarEndpoints.Refuse(400, "invalid_event", "pick one of the task's events");
                        var mine = await instance.GetAsync(cancellation);
                        // One of the events carrying the task's marker, left unpaired (F14).
                        var candidate = items.FirstOrDefault(each => each.EventId == chosen.Subject && each.TaskId is null);
                        if (candidate is null || CalendarJson.ReadData(candidate.SnapshotJson).Marker is not { } marker || marker.Instance != mine || marker.TaskId != row.Subject)
                        {
                            return CalendarEndpoints.Refuse(400, "invalid_event", "pick one of the task's events");
                        }
                        if (paired is not null) return CalendarEndpoints.Refuse(409, "already_paired", "the task already has an event on this calendar");
                        put.Add(Mark(CalendarMarks.Task, CalendarMarks.Pair, new JsonObject { ["eventId"] = chosen.Subject }));
                        break;
                    default:
                        return CalendarEndpoints.Refuse(400, "invalid_action", "no such action on a task");
                }
            }
            else
            {
                var item = items.FirstOrDefault(each => each.EventId == row.Subject);
                if (item is null || item.TaskId is not null) return Results.NotFound();
                switch (request.Action)
                {
                    case "import":
                        var remote = CalendarJson.ReadEvent(item.EventJson);
                        // Someone else's invitation or a kind the service keeps to itself is never imported
                        // (decision 8): the task would write our marker onto their event (Security M1).
                        if (remote.Foreign || remote.SeriesId is not null || remote.Data.Marker is not null)
                        {
                            return CalendarEndpoints.Refuse(409, "not_importable", "this event can't become a task");
                        }
                        put.Add(Mark(CalendarMarks.Event, CalendarMarks.Import));
                        removed.Add(Drop(CalendarMarks.Event, CalendarMarks.Skipped));
                        break;
                    case "skip":
                        put.Add(Mark(CalendarMarks.Event, CalendarMarks.Skipped));
                        removed.Add(Drop(CalendarMarks.Event, CalendarMarks.Import));
                        queue = false;
                        break;
                    default:
                        return CalendarEndpoints.Refuse(400, "invalid_action", "no such action on an event");
                }
            }
            // A removal of a mark being put in the same call is no removal.
            removed.RemoveAll(key => put.Any(mark => mark.Kind == key.Kind && mark.SubjectId == key.SubjectId && mark.Mark == key.Mark));
            if (!await store.SaveMarksAsync(link.Id, put, removed, cancellation)) return Results.NotFound();
            if (queue) await runs.QueueAsync(link.Id, cancellation);
            return Results.Ok(await CalendarEndpoints.ViewAsync(store, runs, link.Id, cancellation));
        }).Doc<CalendarLinkView>("Act on one row of the sync manager; the next run of its calendar does the writing").Refuses(400, 404, 409);

        calendars.MapPost("/{linkId}/pause", async (string linkId, ClaimsPrincipal user, ICalendarStore store, CalendarRuns runs, CalendarChannels channels,
            TimeProvider time, CancellationToken cancellation) =>
        {
            if (await store.LinkAsync(linkId, cancellation) is not { } link || link.AccountId != user.UserId()) return Results.NotFound();
            if (link.Mode == CalendarModes.Off) return CalendarEndpoints.Refuse(409, "calendar_off", "the calendar isn't in use");
            await store.PauseLinkAsync(link, CalendarPause.Person, null, time.GetUtcNow(), anyUse: true, cancellation);
            // Its pushes aren't wanted while paused; resuming opens a channel again after the run.
            await channels.StopAsync(link, cancellation);
            return Results.Ok(await CalendarEndpoints.ViewAsync(store, runs, linkId, cancellation));
        }).Doc<CalendarLinkView>("Pause a calendar's sync; it keeps its items, so resuming runs the normal merge").Refuses(404, 409);

        calendars.MapPost("/{linkId}/resume", async (string linkId, ClaimsPrincipal user, ICalendarStore store, CalendarRuns runs, CancellationToken cancellation) =>
        {
            if (await store.LinkAsync(linkId, cancellation) is not { } link || link.AccountId != user.UserId()) return Results.NotFound();
            // Read again, after asking whether it is syncing: a run that ends in between must not
            // show as finished beside the link as it was before (see ViewAsync).
            if (link.PausedAt is null) return Results.Ok(await CalendarEndpoints.ViewAsync(store, runs, linkId, cancellation));
            await store.ResumeLinkAsync(linkId, allowDeletes: false, cancellation);
            await runs.QueueAsync(linkId, cancellation);
            return Results.Ok(await CalendarEndpoints.ViewAsync(store, runs, linkId, cancellation));
        }).Doc<CalendarLinkView>("Resume a paused calendar (the delete guard still counts)").Refuses(404);

        calendars.MapPost("/{linkId}/allow-deletes", async (string linkId, ClaimsPrincipal user, ICalendarStore store, CalendarRuns runs, CancellationToken cancellation) =>
        {
            if (await store.LinkAsync(linkId, cancellation) is not { } link || link.AccountId != user.UserId()) return Results.NotFound();
            if (link.PauseReason != CalendarPause.DeleteGuard) return CalendarEndpoints.Refuse(409, "not_guarded", "the delete guard hasn't paused this calendar");
            await store.ResumeLinkAsync(linkId, allowDeletes: true, cancellation);
            await runs.QueueAsync(linkId, cancellation);
            return Results.Ok(await CalendarEndpoints.ViewAsync(store, runs, linkId, cancellation));
        }).Doc<CalendarLinkView>("Allow once: resume a calendar the delete guard paused, and let its next run delete").Refuses(404, 409);

        calendars.MapPost("/manager/actions/preview", async (CalendarMassAction request, ClaimsPrincipal user, CalendarMassActions mass, CancellationToken cancellation) =>
            await mass.PreviewAsync(user.UserId(), request, cancellation))
            .Doc<CalendarMassPreview>("What a mass action would do, for its confirm: the events it deletes per calendar; nothing is written").Refuses(400);

        calendars.MapPost("/manager/actions", async (CalendarMassAction request, ClaimsPrincipal user, CalendarMassActions mass, IHostApplicationLifetime lifetime,
            CancellationToken cancellation) =>
            await mass.RunAsync(user.UserId(), request, cancellation, lifetime.ApplicationStopping))
            .Doc<CalendarMassResult>("Act on many rows of the sync manager at once, as one history entry with Undo; the next runs do the calendar writes. "
                + "One that would delete more events than its confirmed preview (expectedDeletes) is refused with the new preview (409 changed_since_preview)")
            .Refuses(400, 409);

        calendars.MapPost("/manager/history/{batchId}/undo", async (string batchId, ClaimsPrincipal user, CalendarMassActions mass, CancellationToken cancellation) =>
            await mass.UndoAsync(user.UserId(), batchId, cancellation))
            .Doc<CalendarUndoResult>("Undo a mass action: what wasn't edited since is put back").Refuses(404, 409);

        calendars.MapGet("/{linkId}/review", async (string linkId, string? tagId, string? listId, ClaimsPrincipal user, ICalendarStore store, CalendarSync engine,
            SharingState sharing, ILogger<CalendarSync> logger, CancellationToken cancellation) =>
        {
            var userId = user.UserId();
            if (await store.LinkAsync(linkId, cancellation) is not { } link || link.AccountId != userId) return Results.NotFound();
            if (link.ReadOnly) return CalendarEndpoints.Refuse(400, "calendar_read_only", "a read-only calendar can only show its events");
            if (CalendarEndpoints.TagProblem(tagId, userId, sharing) is { } tagProblem) return tagProblem;
            if (CalendarEndpoints.ListProblem(listId, userId, sharing) is { } listProblem) return listProblem;
            return await CalendarEndpoints.ListedAsync(linkId, "review", logger, async bounded =>
            {
                var review = await engine.ReviewAsync(link, tagId!, bounded);
                return Results.Ok(new CalendarReviewView(
                    [.. review.Create.Take(MostReviewed)], review.Create.Count, [.. review.Import.Take(MostReviewed)], review.Import.Count,
                    [.. review.Skip.Take(MostReviewed)], review.Skip.Count, review.Pairs, review.Past));
            }, cancellation);
        }).RequireRateLimiting(CalendarEndpoints.ImportPreviewRateLimit)
            .Doc<CalendarReviewView>("The review before syncing with a tag: tasks to create, events to import and events skipped, from a full listing; nothing is written")
            .Refuses(400, 404, 429, 502, 504);

        calendars.MapGet("/{linkId}/cleanup", async (string linkId, ClaimsPrincipal user, ICalendarStore store, CalendarSync engine, ILogger<CalendarSync> logger,
            CancellationToken cancellation) =>
        {
            if (await store.LinkAsync(linkId, cancellation) is not { } link || link.AccountId != user.UserId()) return Results.NotFound();
            if (link.ReadOnly) return CalendarEndpoints.Refuse(400, "calendar_read_only", "PeckList writes nothing to a read-only calendar");
            return await CalendarEndpoints.ListedAsync(linkId, "clean up count", logger,
                async bounded => Results.Ok(await engine.CleanupAsync(link, delete: false, bounded)), cancellation);
        }).RequireRateLimiting(CalendarEndpoints.ImportPreviewRateLimit)
            .Doc<CalendarCleanup>("Count the events Clean up would delete from the calendar, and those it keeps; nothing is written")
            .Refuses(400, 404, 429, 502, 504);

        // Limited as Sync now: each takes the one run lane for a listing and its deletes (Security 1b M2).
        calendars.MapPost("/{linkId}/cleanup", async (string linkId, ClaimsPrincipal user, ICalendarStore store, CalendarRuns runs, CalendarChannels channels,
            CancellationToken cancellation) =>
        {
            if (await store.LinkAsync(linkId, cancellation) is not { } link || link.AccountId != user.UserId()) return Results.NotFound();
            if (link.ReadOnly) return CalendarEndpoints.Refuse(400, "calendar_read_only", "PeckList writes nothing to a read-only calendar");
            // Off first and started over, or the next run would make the events again; nothing is left to pair.
            await store.SaveLinkAsync(link with
            {
                Mode = CalendarModes.Off,
                TagId = null,
                ListId = null,
                ItemsTagId = null,
                SyncToken = null,
                TaskCursor = 0,
                SyncedAt = null,
                PausedAt = null,
                PauseReason = null,
                PauseDetail = null,
                AllowDeletes = false,
            }, cancellation);
            await store.ClearItemsAsync(linkId, cancellation);
            await channels.StopAsync(link, cancellation);
            runs.QueueCleanup(linkId);
            return Results.Accepted($"/api/calendars/{linkId}", await CalendarEndpoints.ViewAsync(store, runs, linkId, cancellation));
        }).RequireRateLimiting(CalendarEndpoints.SyncNowRateLimit)
            .Doc<CalendarLinkView>("Clean up: turn the calendar off and delete the events PeckList put on it, in the background", StatusCodes.Status202Accepted)
            .Refuses(400, 404, 429);

        calendars.MapGet("/{linkId}/delete", async (string linkId, ClaimsPrincipal user, ICalendarStore store, CalendarSync engine, ILogger<CalendarSync> logger,
            CancellationToken cancellation) =>
        {
            if (await store.LinkAsync(linkId, cancellation) is not { } link || link.AccountId != user.UserId()) return Results.NotFound();
            if (!link.MadeByPeckList || link.ReadOnly) return CalendarEndpoints.Refuse(400, "calendar_not_made", "PeckList deletes only calendars it made");
            return await CalendarEndpoints.ListedAsync(linkId, "delete count", logger,
                async bounded => Results.Ok(await engine.DeleteCountAsync(link, bounded)), cancellation);
        }).RequireRateLimiting(CalendarEndpoints.ImportPreviewRateLimit)
            .Doc<CalendarDeleteCount>("Count the events \"Delete this calendar\" deletes with a calendar PeckList made; nothing is written")
            .Refuses(400, 404, 429, 502, 504);

        // Limited as Clean up: a delete at the service (Manager, PL-134 delete of made calendars).
        calendars.MapPost("/{linkId}/delete", async (string linkId, ClaimsPrincipal user, ICalendarStore store, CalendarSync engine, CalendarChannels channels,
            ILogger<CalendarSync> logger, CancellationToken cancellation) =>
        {
            if (await store.LinkAsync(linkId, cancellation) is not { } link || link.AccountId != user.UserId()) return Results.NotFound();
            if (!link.MadeByPeckList || link.ReadOnly) return CalendarEndpoints.Refuse(400, "calendar_not_made", "PeckList deletes only calendars it made");
            using var bounded = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            bounded.CancelAfter(CalendarEndpoints.EndAtProviderWithin);
            try
            {
                await channels.StopAsync(link, cancellation);
                await engine.DeleteCalendarAsync(link, bounded.Token);
            }
            catch (CalendarProblem problem)
            {
                // The fixed code only: never the service's own words.
                return CalendarEndpoints.Refuse(502, problem.Code, "the calendar service did not delete the calendar");
            }
            catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
            {
                return CalendarEndpoints.Refuse(504, CalendarSync.TimedOut, "the calendar took too long to answer");
            }
            // The link goes with its items, marks and history; the tasks keep their tag, so they sync
            // again only where another calendar syncs that tag. A run still going needs no lock: every
            // write it makes (run record, items, marks, history, pause) is only while the link is
            // there, so after this it writes nothing (store contract, Dev 1 2b Q1).
            await store.DeleteLinkAsync(linkId, cancellation);
            logger.LogInformation("Calendar link {Link}: its calendar, made by PeckList, was deleted", linkId);
            return Results.NoContent();
        }).RequireRateLimiting(CalendarEndpoints.SyncNowRateLimit)
            .Doc("Delete a calendar PeckList made, with its events, at the service, and forget it here", StatusCodes.Status204NoContent)
            .Refuses(400, 404, 429, 502, 504);

        // A calendar deleted outside PeckList: its link stops (paused as gone), and the person removes it.
        calendars.MapPost("/{linkId}/remove", async (string linkId, ClaimsPrincipal user, ICalendarStore store, CalendarChannels channels,
            CancellationToken cancellation) =>
        {
            if (await store.LinkAsync(linkId, cancellation) is not { } link || link.AccountId != user.UserId()) return Results.NotFound();
            if (link.PauseReason != CalendarPause.Gone) return CalendarEndpoints.Refuse(409, "calendar_not_gone", "the calendar is still there");
            await channels.StopAsync(link, cancellation);
            await store.DeleteLinkAsync(linkId, cancellation);
            return Results.NoContent();
        }).RequireRateLimiting(CalendarEndpoints.SyncNowRateLimit)
            .Doc("Forget a calendar that was deleted outside PeckList", StatusCodes.Status204NoContent)
            .Refuses(404, 409, 429);

        calendars.MapGet("/manager/history", async (string? link, string? cursor, int? limit, ClaimsPrincipal user, ICalendarStore store, CancellationToken cancellation) =>
            await HistoryAsync(user.UserId(), link, cursor, limit, store, cancellation))
            .Doc<CalendarHistoryPage>("The sync history of your calendars (30 days), newest first").Refuses(400);

        calendars.MapGet("/{linkId}/history", async (string linkId, string? cursor, int? limit, ClaimsPrincipal user, ICalendarStore store, CancellationToken cancellation) =>
        {
            if (await store.LinkAsync(linkId, cancellation) is not { } found || found.AccountId != user.UserId()) return Results.NotFound();
            return await HistoryAsync(user.UserId(), linkId, cursor, limit, store, cancellation);
        }).Doc<CalendarHistoryPage>("One calendar's sync history (30 days), newest first").Refuses(400, 404);

        return calendars;
    }

    private static async Task<IResult> HistoryAsync(string userId, string? linkId, string? cursor, int? limit, ICalendarStore store, CancellationToken cancellation)
    {
        (DateTimeOffset, string)? before = null;
        if (cursor is not null)
        {
            var cut = cursor.IndexOf(':', StringComparison.Ordinal);
            if (cut <= 0 || !long.TryParse(cursor[..cut], NumberStyles.None, CultureInfo.InvariantCulture, out var at))
            {
                return CalendarEndpoints.Refuse(400, "invalid_cursor", "the cursor is the next value of the page before");
            }
            before = (DateTimeOffset.FromUnixTimeMilliseconds(at), cursor[(cut + 1)..]);
        }
        var most = Math.Clamp(limit ?? DefaultPerPage, 1, MostPerPage);
        var names = (await store.LinksAsync(userId, cancellation)).ToDictionary(each => each.Id, each => each.Name, StringComparer.Ordinal);
        var entries = await store.HistoryAsync(userId, linkId, before, most + 1, cancellation);
        var page = entries.Take(most).Select(entry => new CalendarHistoryView(entry.Id, entry.BatchId, entry.LinkId, names.GetValueOrDefault(entry.LinkId) ?? "",
            entry.Kind, entry.Action, JsonNode.Parse(entry.SummaryJson), entry.UndoJson is not null, entry.CreatedAt)).ToList();
        var next = entries.Count > most ? $"{page[^1].At.ToUnixTimeMilliseconds().ToString(CultureInfo.InvariantCulture)}:{page[^1].Id}" : null;
        return Results.Ok(new CalendarHistoryPage(page, next));
    }

    /// <summary>
    /// Every row of the person's calendars, built in memory: a person's scale is small enough. Synced
    /// rows come from each sync link's items, marks and the person's tasks in its scope; calendar rows
    /// from shown calendars' events and the events a synced calendar skipped.
    /// </summary>
    internal static async Task<List<CalendarManagerItem>> RowsAsync(string userId, ICalendarStore store, CalendarSync engine, CalendarInstance instance,
        IEntityStore entities, SharingState sharing, TimeProvider time, CancellationToken cancellation)
    {
        var rows = new List<CalendarManagerItem>();
        var links = (await store.LinksAsync(userId, cancellation)).Where(each => each.Mode != CalendarModes.Off).ToList();
        if (links.Count == 0) return rows;
        var mine = await instance.GetAsync(cancellation);
        var zone = await engine.ZoneAsync(userId, cancellation);
        var today = ImportWindow.Today(time.GetUtcNow(), zone);
        var providers = (await store.AccountsAsync(userId, cancellation)).ToDictionary(each => each.Id, each => each.Provider, StringComparer.Ordinal);
        Dictionary<string, JsonObject>? tasks = null;
        foreach (var link in links)
        {
            var items = await store.ItemsAsync(link.Id, cancellation);
            // Only Google events have a page to open; a CalDAV event's raw form isn't Google's JSON anyway.
            var google = providers.GetValueOrDefault(link.CalendarAccountId) == "google";
            string? UrlOf(string? raw) => google ? CalendarEventLinks.GoogleUrl(raw) : null;
            if (link.Mode == CalendarModes.Show)
            {
                foreach (var item in items)
                {
                    var shown = CalendarJson.ReadEvent(item.EventJson);
                    if (shown.SeriesId is not null) continue;
                    rows.Add(EventRow(link, shown, "shown", null, UrlOf(shown.Raw)));
                }
                continue;
            }
            var visible = tasks ??= (await entities.GetManyAsync(await entities.VisibleIdsAsync(userId, "tasks", false, cancellation), cancellation))
                .Where(each => each.Collection == "tasks").ToDictionary(each => each.Id, each => each.Doc, StringComparer.Ordinal);
            var marks = await store.MarksAsync(link.Id, cancellation);
            var leftOut = marks.Where(each => each.Mark == CalendarMarks.LeftOut).Select(each => each.SubjectId).ToHashSet(StringComparer.Ordinal);
            var skipped = marks.Where(each => each.Mark == CalendarMarks.Skipped).Select(each => each.SubjectId).ToHashSet(StringComparer.Ordinal);
            var attention = marks.Where(each => each.Mark == CalendarMarks.Attention).ToDictionary(each => each.SubjectId, StringComparer.Ordinal);
            var unpaired = items.Where(each => each.TaskId is null).Select(each => each.EventId).ToHashSet(StringComparer.Ordinal);
            var seen = new HashSet<string>(StringComparer.Ordinal);
            void TaskRow(string taskId, string? eventId, string? eventTitle, string? eventDate, string? eventUrl = null)
            {
                if (!seen.Add(taskId)) return;
                var doc = visible.GetValueOrDefault(taskId);
                // A task the person can't see any more shows nothing of it.
                if (doc is null && eventId is null) return;
                string state;
                string? reason = null;
                IReadOnlyList<string>? candidates = null;
                if (leftOut.Contains(taskId)) state = "left_out";
                else if (attention.TryGetValue(taskId, out var needs))
                {
                    state = "attention";
                    reason = needs.Reason;
                    if (needs.Reason == CalendarMarks.AmbiguousSeries && CalendarJson.FromJson<JsonObject>(needs.DataJson)?["events"] is JsonArray events)
                    {
                        // Only those still there unpaired: one deleted since can't be picked.
                        candidates = [.. events.Select(each => (string?)each).OfType<string>().Where(unpaired.Contains)
                            .Select(id => RowId(CalendarMarks.Event, link.Id, id))];
                    }
                }
                else state = eventId is null ? "waiting" : "synced";
                rows.Add(new CalendarManagerItem(RowId(CalendarMarks.Task, link.Id, taskId), "synced", link.Id, link.Name, taskId, eventId,
                    doc is null ? eventTitle ?? "" : CalendarMapping.Plain(doc["title"]), link.TagId, doc is null ? null : (string?)Text(doc["listId"]),
                    doc is null ? eventDate : TaskDate(doc) ?? eventDate, state, reason, candidates, eventUrl));
            }
            foreach (var item in items.Where(each => each.TaskId is not null))
            {
                var data = CalendarJson.ReadData(item.SnapshotJson);
                TaskRow(item.TaskId!, item.EventId, data.Summary, data.Start.Value, google ? UrlOf(CalendarJson.ReadEvent(item.EventJson).Raw) : null);
            }
            // Marked tasks with no event: left out before their first, or needing attention.
            foreach (var taskId in leftOut.Concat(attention.Keys).Where(visible.ContainsKey)) TaskRow(taskId, null, null, null);
            // Waiting: in the calendar's scope (live, tagged, dated, open) with no event yet.
            if (link.TagId is { } tag)
            {
                foreach (var (taskId, doc) in visible)
                {
                    if (seen.Contains(taskId) || doc["deletedAt"] is not null || !CalendarSync.IsTagged(doc, tag) || CalendarSync.IsClosed(doc)) continue;
                    if (CalendarMapping.EventOf(doc, new EventMarker(mine, taskId), zone) is null) continue;
                    TaskRow(taskId, null, null, null);
                }
            }
            foreach (var item in items.Where(each => each.TaskId is null))
            {
                var remote = CalendarJson.ReadEvent(item.EventJson);
                if (remote.SeriesId is not null) continue;
                rows.Add(EventRow(link, remote, "skipped", SkipReason(remote, skipped, mine, today, zone), UrlOf(remote.Raw)));
            }
        }
        return rows;
    }

    private static CalendarManagerItem EventRow(CalendarLink link, RemoteEvent remote, string state, string? reason, string? url) =>
        new(RowId(CalendarMarks.Event, link.Id, remote.Id), "calendar", link.Id, link.Name, null, remote.Id, remote.Data.Summary, null, null,
            remote.Data.Start.Value, state, reason, EventUrl: url);

    /// <summary>Why a synced calendar's event isn't a task.</summary>
    private static string SkipReason(RemoteEvent remote, IReadOnlySet<string> skipped, string mine, DateOnly today, string zone)
    {
        // What the event is comes before the person's skip: a skipped invitation or marked event
        // says why it can't be imported, so the page doesn't offer an Import the server refuses (Dev 1 R3).
        if (remote.ForeignReason is { } foreign) return foreign;
        if (remote.Data.Marker is { } marker) return marker.Instance == mine ? "unpaired" : "other_server";
        if (skipped.Contains(remote.Id)) return "skipped";
        if (!ImportWindow.InWindow(remote.Data, today, zone)) return "in_the_past";
        return "not_imported";
    }

    /// <summary>A task's date as written: its schedule's start, or its due date.</summary>
    private static string? TaskDate(JsonObject doc) =>
        doc["schedule"] is JsonObject schedule && Text(schedule["start"]) is { } start ? start
        : doc["due"] is JsonObject due && Text(due["at"]) is { } at ? at
        : null;

    private static string? Text(JsonNode? node) => node is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;

    /// <summary>The day part of a date as written; a shorter one (a shared task's writer can store anything) as it is (Dev 1 D3).</summary>
    internal static string Day(string date) => date.Length >= 10 ? date[..10] : date;

    internal static bool IsDay(string text) => DateOnly.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _);

    /// <summary>A row's id: its kind, calendar and task or event id together, opaque to the client.</summary>
    internal static string RowId(string kind, string linkId, string subject) =>
        Convert.ToBase64String(Encoding.UTF8.GetBytes($"{kind}\n{linkId}\n{subject}")).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    internal static (string Kind, string LinkId, string Subject)? ReadRowId(string? id)
    {
        if (string.IsNullOrEmpty(id) || id.Length > 2048) return null;
        try
        {
            var padded = id.Replace('-', '+').Replace('_', '/');
            padded += new string('=', (4 - padded.Length % 4) % 4);
            var parts = Encoding.UTF8.GetString(Convert.FromBase64String(padded)).Split('\n', 3);
            return parts.Length == 3 && parts[0] is CalendarMarks.Task or CalendarMarks.Event && parts[1].Length > 0 && parts[2].Length > 0
                ? (parts[0], parts[1], parts[2])
                : null;
        }
        catch (FormatException)
        {
            return null;
        }
    }
}
