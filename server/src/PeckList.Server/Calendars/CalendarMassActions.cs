using System.Text.Json.Nodes;
using PeckList.Core;
using PeckList.Core.Calendars;
using PeckList.Core.Sharing;
using PeckList.Core.Storage;
using PeckList.Server.Api;

namespace PeckList.Server.Calendars;

/// <summary>
/// A mass action of the sync manager (spec: PL-134, Sync Manager): <c>retag</c> (with <see cref="TagId"/>),
/// <c>remove</c> (the calendar's tag taken off), <c>leave_out</c>, <c>delete</c> (to Trash),
/// <c>move</c> (with <see cref="ListId"/>), <c>complete</c>, <c>hide</c> (shown events only) on the rows
/// named by <see cref="Ids"/> or matched by <see cref="Filter"/>; or <c>add</c>, which tags every open
/// task of <see cref="ListId"/>, or the tasks <see cref="TaskIds"/>, with <see cref="LinkId"/>'s tag.
/// <see cref="ExpectedDeletes"/> is the delete count of the preview the person confirmed: an action that
/// would now delete more is refused with the new preview (an action that deletes nothing needs none).
/// </summary>
public sealed record CalendarMassAction(
    string? Action, IReadOnlyList<string>? Ids = null, CalendarManagerFilter? Filter = null, string? TagId = null, string? ListId = null,
    string? LinkId = null, IReadOnlyList<string>? TaskIds = null, int? ExpectedDeletes = null);

/// <summary>
/// A mass action refused because it would now delete more events than the preview the person confirmed
/// (<c>changed_since_preview</c>), with the new preview to show them.
/// </summary>
public sealed record CalendarMassRefusal(string Error, string Message, CalendarMassPreview Preview);

/// <summary>What a mass action would do to one calendar: events deleted from it and made on it.</summary>
public sealed record CalendarMassEffect(string LinkId, string Calendar, int Deletes, int Creates);

/// <summary>
/// What a mass action would do, for its confirm: how many tasks or events it changes, how many of the
/// chosen rows it doesn't apply to, the events it deletes, per calendar, and for <c>retag</c> whether
/// the new tag is synced to no calendar (its tasks then leave every calendar).
/// </summary>
public sealed record CalendarMassPreview(int Changes, int Skipped, int DeleteCount, IReadOnlyList<CalendarMassEffect> Calendars, bool TagUnsynced);

/// <summary>
/// A mass action done: its history batch (null when nothing changed), the tasks or events changed, those
/// the sharing rules refused, the chosen rows it doesn't apply to, and the events its runs will delete.
/// </summary>
public sealed record CalendarMassResult(string? BatchId, int Changed, int Refused, int Skipped, int DeleteCount);

/// <summary>An Undo done: its own history batch, what was put back, and what wasn't (edited since, or refused).</summary>
public sealed record CalendarUndoResult(string? BatchId, int Undone, int NotUndone);

/// <summary>
/// The sync manager's mass actions and their Undo. Task edits go through <see cref="TaskWrites"/> as the
/// person, so the sharing rules decide what they may change and a refusal is counted. Each link a task
/// leaves gets an <c>allow_delete</c> mark for it before the edit, so the delete guard doesn't count a
/// delete the person asked for; one the edit didn't make is taken back after. The calendar writes are
/// the next runs'.
/// </summary>
public sealed class CalendarMassActions(
    ICalendarStore store, CalendarSync engine, CalendarInstance instance, IEntityStore entities, SharingState sharing, TaskWrites writes,
    CalendarRuns runs, TimeProvider time)
{
    /// <summary>The most rows or tasks one action takes.</summary>
    public const int MostTargets = 5000;

    private static readonly string[] Actions = ["retag", "remove", "leave_out", "delete", "move", "complete", "hide", "add"];

    private const string TagsOp = "tags";
    private const string DeletedOp = "deleted";
    private const string ListOp = "list";
    private const string StatusOp = "status";

    /// <summary>What Undo puts back, per history entry: task fields by their clocks, marks by their times, hidden events.</summary>
    internal sealed record UndoData(List<UndoTask> Tasks, List<UndoMark> Marks, List<UndoHidden> Hidden);

    /// <param name="Hlc">The clock the action wrote: a field written since has another, and isn't undone.</param>
    internal sealed record UndoTask(string Id, string Op, List<UndoTag>? Tags = null, string? Was = null, string? Hlc = null, string? Parent = null,
        string? Section = null);

    internal sealed record UndoTag(string Tag, bool Was, string? Hlc);

    internal sealed record UndoMark(string Kind, string Subject, string Mark, long At);

    internal sealed record UndoHidden(string EventId, string? Was, string? Wrote);

    /// <summary>The person's links, which tasks each synced one has paired, and those it leaves out.</summary>
    private sealed class Context
    {
        public required string UserId { get; init; }
        public required string Mine { get; init; }
        public required string Zone { get; init; }
        public required Dictionary<string, CalendarLink> Links { get; init; }
        public required List<CalendarLink> Synced { get; init; }
        public required Dictionary<string, HashSet<string>> Paired { get; init; }
        public required Dictionary<string, HashSet<string>> LeftOut { get; init; }
    }

    /// <summary>One task the action edits, under the link its row came from (where its history goes).</summary>
    private sealed record Target(string TaskId, string Home, IReadOnlyList<string> RowTags);

    private sealed class Plan
    {
        public required Context Context { get; init; }
        public required string Action { get; init; }
        public string? NewTag { get; init; }
        public string? ListId { get; init; }
        public List<Target> Tasks { get; } = [];
        public List<CalendarManagerItem> Shown { get; } = [];
        public List<(string LinkId, string TaskId)> LeaveOut { get; } = [];
        public int Skipped { get; set; }
    }

    /// <summary>Per link: the tasks the action took off it (allow_delete) and its history entry's counts and undo.</summary>
    private sealed class Ledger
    {
        public int Changed;
        public int Refused;
        public int Deletes;
        public List<string> Titles { get; } = [];
        public UndoData Undo { get; } = new([], [], []);
    }

    /// <summary>
    /// What the plan would do as the tasks stand now: each calendar's events deleted and made (a task
    /// counted once, however many chosen rows reach it), and the tasks changed, subtasks going to Trash
    /// or closing with their parent included.
    /// </summary>
    private sealed record Forecast(HashSet<(string LinkId, string TaskId)> Deletes, HashSet<(string LinkId, string TaskId)> Creates, HashSet<string> Changed);

    private async Task<Forecast> ForecastAsync(Plan plan, CancellationToken cancellation)
    {
        var forecast = new Forecast([], [], new HashSet<string>(StringComparer.Ordinal));
        foreach (var target in plan.Tasks)
        {
            var ids = Family(plan.Action, target.TaskId);
            var before = await DocsAsync(ids, cancellation);
            if (!before.ContainsKey(target.TaskId)) continue;
            var after = Predict(plan, target, before);
            forecast.Deletes.UnionWith(TakenOff(plan.Context, ids, before, after));
            forecast.Creates.UnionWith(PutOn(plan.Context, ids, before, after));
            forecast.Changed.UnionWith(plan.Action switch
            {
                "delete" => ids.Where(id => before.TryGetValue(id, out var doc) && doc["deletedAt"] is null),
                "complete" => ids.Where(id => before.TryGetValue(id, out var doc) && !CalendarSync.IsClosed(doc)),
                _ => [target.TaskId],
            });
        }
        return forecast;
    }

    private static CalendarMassPreview PreviewOf(Plan plan, Forecast forecast)
    {
        var context = plan.Context;
        var effects = forecast.Deletes.Select(each => each.LinkId).Union(forecast.Creates.Select(each => each.LinkId))
            .Select(linkId => new CalendarMassEffect(linkId, context.Links[linkId].Name, forecast.Deletes.Count(each => each.LinkId == linkId),
                forecast.Creates.Count(each => each.LinkId == linkId)))
            .OrderBy(each => each.Calendar, StringComparer.CurrentCultureIgnoreCase).ToList();
        var unsynced = plan.Action == "retag" && !context.Synced.Any(link => link.TagId == plan.NewTag);
        return new CalendarMassPreview(forecast.Changed.Count + plan.Shown.Count + plan.LeaveOut.Count, plan.Skipped, forecast.Deletes.Count, effects, unsynced);
    }

    public async Task<IResult> PreviewAsync(string userId, CalendarMassAction request, CancellationToken cancellation)
    {
        var (plan, problem) = await PlanAsync(userId, request, cancellation);
        if (plan is null) return problem!;
        return Results.Ok(PreviewOf(plan, await ForecastAsync(plan, cancellation)));
    }

    /// <param name="stopping">
    /// The server's own token, not the request's: once begun, the action goes on to its end and its
    /// history whoever gave up waiting (a proxy's timeout, a closed tab), so what it did can be undone
    /// (Dev 1 1b E2).
    /// </param>
    public async Task<IResult> RunAsync(string userId, CalendarMassAction request, CancellationToken cancellation, CancellationToken stopping = default)
    {
        var (plan, problem) = await PlanAsync(userId, request, cancellation);
        if (plan is null) return problem!;
        // Held to its confirm: deletes the person didn't see counted go nowhere past the guard (Dev 1 1b E1).
        var forecast = await ForecastAsync(plan, cancellation);
        if (forecast.Deletes.Count > (request.ExpectedDeletes ?? 0))
        {
            return Results.Json(new CalendarMassRefusal("changed_since_preview",
                $"this would delete {forecast.Deletes.Count} events now; look at the preview again", PreviewOf(plan, forecast)), statusCode: StatusCodes.Status409Conflict);
        }
        var context = plan.Context;
        var ledgers = new Dictionary<string, Ledger>(StringComparer.Ordinal);
        Ledger LedgerOf(string linkId) => ledgers.TryGetValue(linkId, out var found) ? found : ledgers[linkId] = new Ledger();
        var queue = new HashSet<string>(StringComparer.Ordinal);
        var refused = 0;
        var changed = 0;
        var deleteCount = 0;
        var now = Now();
        string? batchId = null;
        try
        {
            foreach (var target in plan.Tasks)
            {
                stopping.ThrowIfCancellationRequested();
                var ids = Family(plan.Action, target.TaskId);
                var before = await DocsAsync(ids, stopping);
                if (!before.TryGetValue(target.TaskId, out var doc) || doc["deletedAt"] is not null && plan.Action != "delete")
                {
                    plan.Skipped++;
                    continue;
                }
                var (status, after, off) = await EditAsync(context, ids, before, Predict(plan, target, before), () => WriteAsync(plan, target, doc, stopping), stopping);
                var ledger = LedgerOf(target.Home);
                if (status == StatusCodes.Status404NotFound)
                {
                    // Gone or out of sight since the plan: passed by, not refused.
                    plan.Skipped++;
                    continue;
                }
                if (status >= 400)
                {
                    refused++;
                    ledger.Refused++;
                    continue;
                }
                if (status != StatusCodes.Status200OK) continue;
                changed++;
                ledger.Changed++;
                if (ledger.Titles.Count < CalendarRun.MostTitles) ledger.Titles.Add(CalendarMapping.Plain(doc["title"]));
                if (plan.Action == "complete")
                {
                    // Its open subtasks closed with it; a repeating task moved on instead, which can't be put back.
                    if (Text(doc["recurrence"]) is not { Length: > 0 })
                    {
                        ledger.Undo.Tasks.AddRange(ids.Where(id => before.TryGetValue(id, out var was) && !CalendarSync.IsClosed(was)
                                && after.TryGetValue(id, out var closed) && CalendarSync.IsClosed(closed))
                            .Select(id => new UndoTask(id, StatusOp, Hlc: FieldClock(after[id], "status"))));
                    }
                }
                else if (UndoOf(plan, target.TaskId, doc, after[target.TaskId]) is { } undo) ledger.Undo.Tasks.Add(undo);
                foreach (var (linkId, _) in off)
                {
                    LedgerOf(linkId).Deletes++;
                    deleteCount++;
                    queue.Add(linkId);
                }
                queue.Add(target.Home);
                // The new tag's calendar, or the one tasks were added to, makes their events.
                foreach (var link in context.Synced.Where(link => link.TagId == plan.NewTag || (plan.Action == "add" && link.Id == target.Home))) queue.Add(link.Id);
            }

            foreach (var group in plan.LeaveOut.GroupBy(each => each.LinkId))
            {
                var put = group.Select(each => new CalendarMark(group.Key, CalendarMarks.Task, each.TaskId, CalendarMarks.LeftOut, null, null, now)).ToList();
                // As Leave out on one row: what was asked of the task before is dropped with it.
                var removed = group.SelectMany(each => new[] { CalendarMarks.Attention, CalendarMarks.Retry, CalendarMarks.Pair }
                    .Select(mark => new CalendarMarkKey(CalendarMarks.Task, each.TaskId, mark, now))).ToList();
                if (!await store.SaveMarksAsync(group.Key, put, removed, stopping)) continue;
                var ledger = LedgerOf(group.Key);
                foreach (var (_, taskId) in group)
                {
                    changed++;
                    ledger.Changed++;
                    ledger.Undo.Marks.Add(new UndoMark(CalendarMarks.Task, taskId, CalendarMarks.LeftOut, now.ToUnixTimeMilliseconds()));
                    if (ledger.Titles.Count < CalendarRun.MostTitles && sharing.Index.LiveDocOf(taskId, "tasks") is { } task) ledger.Titles.Add(CalendarMapping.Plain(task["title"]));
                }
            }

            foreach (var group in plan.Shown.GroupBy(each => each.LinkId))
            {
                var items = (await store.ItemsAsync(group.Key, stopping)).ToDictionary(each => each.EventId, StringComparer.Ordinal);
                var put = new List<CalendarItem>();
                var ledger = LedgerOf(group.Key);
                foreach (var row in group)
                {
                    if (row.EventId is null || !items.TryGetValue(row.EventId, out var item) || HiddenMarks.Read(item.HiddenJson).All)
                    {
                        plan.Skipped++;
                        continue;
                    }
                    var hidden = HiddenMarks.Read(item.HiddenJson).Hide(null).Write();
                    put.Add(item with { HiddenJson = hidden });
                    ledger.Undo.Hidden.Add(new UndoHidden(item.EventId, item.HiddenJson, hidden));
                    if (ledger.Titles.Count < CalendarRun.MostTitles) ledger.Titles.Add(row.Title);
                    changed++;
                    ledger.Changed++;
                }
                if (put.Count > 0) await store.SaveItemsAsync(group.Key, put, [], stopping);
            }
        }
        finally
        {
            // Whatever ended the loop (the end, a failure, the server stopping), what was done goes in
            // the history with its Undo, and its calendars run.
            if (ledgers.Values.Any(each => each.Changed > 0))
            {
                batchId = Ids.NewUlid(time);
                await store.AddHistoryAsync([.. ledgers.Where(pair => pair.Value.Changed > 0 || pair.Value.Deletes > 0).Select(pair => Entry(userId, batchId, pair.Key,
                    plan.Action, new JsonObject
                    {
                        ["changed"] = pair.Value.Changed,
                        ["refused"] = pair.Value.Refused,
                        ["deletes"] = pair.Value.Deletes,
                        ["titles"] = new JsonArray([.. pair.Value.Titles.Select(title => (JsonNode?)title)]),
                    }, pair.Value.Undo))], CancellationToken.None);
            }
            foreach (var linkId in queue.Where(id => context.Links.GetValueOrDefault(id)?.Mode == CalendarModes.Sync)) await runs.QueueAsync(linkId, CancellationToken.None);
        }
        return Results.Ok(new CalendarMassResult(batchId, changed, refused, plan.Skipped, deleteCount));
    }

    public async Task<IResult> UndoAsync(string userId, string batchId, CancellationToken cancellation)
    {
        var entries = await store.HistoryBatchAsync(userId, batchId, cancellation);
        if (entries.Count == 0) return Results.NotFound();
        if (entries.All(entry => entry.UndoJson is null) || entries.Any(entry => entry.Kind != CalendarHistoryKinds.Action))
        {
            return CalendarEndpoints.Refuse(409, "cannot_undo", "this entry has no Undo, or it was used already");
        }
        // Taken first: two Undo presses at once put things back once.
        if (!await store.TakeUndoAsync(userId, batchId, cancellation)) return CalendarEndpoints.Refuse(409, "cannot_undo", "this entry has no Undo, or it was used already");
        var context = await ContextAsync(userId, cancellation);
        var undone = 0;
        var notUndone = 0;
        var touched = new Dictionary<string, (int Undone, int NotUndone)>(StringComparer.Ordinal);
        var queue = new HashSet<string>(StringComparer.Ordinal);
        foreach (var entry in entries)
        {
            if (CalendarJson.FromJson<UndoData>(entry.UndoJson) is not { } data) continue;
            var (back, kept) = (0, 0);
            foreach (var task in data.Tasks)
            {
                var status = await UndoTaskAsync(context, task, queue, cancellation);
                if (status == StatusCodes.Status200OK) back++;
                else kept++;
            }
            if (data.Marks.Count > 0)
            {
                // Only marks as old as the action's: one written again since stays.
                await store.SaveMarksAsync(entry.LinkId, [], [.. data.Marks.Select(mark =>
                    new CalendarMarkKey(mark.Kind, mark.Subject, mark.Mark, DateTimeOffset.FromUnixTimeMilliseconds(mark.At)))], cancellation);
                back += data.Marks.Count;
                queue.Add(entry.LinkId);
            }
            if (data.Hidden.Count > 0)
            {
                var items = (await store.ItemsAsync(entry.LinkId, cancellation)).ToDictionary(each => each.EventId, StringComparer.Ordinal);
                var put = new List<CalendarItem>();
                foreach (var hidden in data.Hidden)
                {
                    // Ticked or unticked since: the person's later choice stands.
                    if (items.TryGetValue(hidden.EventId, out var item) && item.HiddenJson == hidden.Wrote)
                    {
                        put.Add(item with { HiddenJson = hidden.Was });
                        back++;
                    }
                    else kept++;
                }
                if (put.Count > 0) await store.SaveItemsAsync(entry.LinkId, put, [], cancellation);
            }
            touched[entry.LinkId] = (back, kept);
            undone += back;
            notUndone += kept;
        }
        var undoBatch = Ids.NewUlid(time);
        await store.AddHistoryAsync([.. touched.Select(pair => Entry(userId, undoBatch, pair.Key, "undo", new JsonObject
        {
            ["of"] = batchId,
            ["undone"] = pair.Value.Undone,
            ["notUndone"] = pair.Value.NotUndone,
        }, null))], cancellation);
        foreach (var linkId in queue.Where(id => context.Links.GetValueOrDefault(id)?.Mode == CalendarModes.Sync)) await runs.QueueAsync(linkId, cancellation);
        return Results.Ok(new CalendarUndoResult(undoBatch, undone, notUndone));
    }

    /// <summary>One task put back as it was, unless the field was written since (another clock); 200 when it was.</summary>
    private async Task<int> UndoTaskAsync(Context context, UndoTask undo, HashSet<string> queue, CancellationToken cancellation)
    {
        if (await entities.GetAsync(undo.Id, cancellation) is not { Collection: "tasks" } stored || !sharing.Index.Viewers(undo.Id).Contains(context.UserId))
        {
            return StatusCodes.Status404NotFound;
        }
        var doc = stored.Doc;
        int status;
        switch (undo.Op)
        {
            case TagsOp when undo.Tags is { Count: > 0 } tags:
                if (tags.Any(tag => ElementClock(doc, "tags", tag.Tag) != tag.Hlc)) return StatusCodes.Status409Conflict;
                var before = new Dictionary<string, JsonObject>(StringComparer.Ordinal) { [undo.Id] = doc };
                var predicted = new Dictionary<string, JsonObject>(StringComparer.Ordinal) { [undo.Id] = WithTags(doc, tags.Select(tag => (tag.Tag, tag.Was))) };
                (status, _, var off) = await EditAsync(context, [undo.Id], before, predicted,
                    () => writes.SetTagsAsync(context.UserId, undo.Id, [.. tags.Select(tag => (tag.Tag, tag.Was))], cancellation), cancellation);
                foreach (var (linkId, _) in off) queue.Add(linkId);
                // Back on a calendar: its run makes the event again.
                foreach (var link in context.Synced.Where(link => tags.Any(tag => tag.Was && tag.Tag == link.TagId))) queue.Add(link.Id);
                break;
            case DeletedOp:
                if (doc["deletedAt"] is null || FieldClock(doc, "deletedAt") != undo.Hlc) return StatusCodes.Status409Conflict;
                status = Status(await writes.RestoreAsync(context.UserId, undo.Id, cancellation));
                foreach (var link in context.Synced.Where(link => CalendarSync.IsTagged(doc, link.TagId!))) queue.Add(link.Id);
                break;
            case ListOp when undo.Was is not null:
                if (FieldClock(doc, "listId") != undo.Hlc) return StatusCodes.Status409Conflict;
                status = Status(await writes.UpdateTaskAsync(context.UserId, undo.Id,
                    new JsonObject { ["listId"] = undo.Was, ["parentId"] = undo.Parent, ["sectionId"] = undo.Section }, cancellation));
                break;
            case StatusOp:
                if (FieldClock(doc, "status") != undo.Hlc) return StatusCodes.Status409Conflict;
                status = Status(await writes.ReopenAsync(context.UserId, undo.Id, cancellation));
                break;
            default:
                return StatusCodes.Status409Conflict;
        }
        return status is >= 200 and < 300 ? StatusCodes.Status200OK : status;
    }

    /// <summary>
    /// An edit with its allow_delete marks: written for the links the edit is predicted to take its
    /// tasks off, before the edit, so a run in between never counts them; then set to what the edit did.
    /// </summary>
    private async Task<(int Status, Dictionary<string, JsonObject> After, List<(string LinkId, string TaskId)> Off)> EditAsync(
        Context context, IReadOnlyList<string> ids, Dictionary<string, JsonObject> before, Dictionary<string, JsonObject> predicted, Func<Task<int>> write,
        CancellationToken cancellation)
    {
        var at = Now();
        var expected = TakenOff(context, ids, before, predicted);
        await SaveAllowAsync(expected, [], at, cancellation);
        var status = await write();
        var after = status == StatusCodes.Status200OK ? await DocsAsync(ids, cancellation) : before;
        var actual = TakenOff(context, ids, before, after);
        await SaveAllowAsync(actual.Except(expected).ToList(), expected.Except(actual).ToList(), at, cancellation);
        return (status, after, actual);
    }

    private async Task SaveAllowAsync(IReadOnlyList<(string LinkId, string TaskId)> put, IReadOnlyList<(string LinkId, string TaskId)> removed, DateTimeOffset at,
        CancellationToken cancellation)
    {
        foreach (var linkId in put.Select(each => each.LinkId).Concat(removed.Select(each => each.LinkId)).Distinct(StringComparer.Ordinal))
        {
            await store.SaveMarksAsync(linkId,
                [.. put.Where(each => each.LinkId == linkId).Select(each => new CalendarMark(linkId, CalendarMarks.Task, each.TaskId, CalendarMarks.AllowDelete, null, null, at))],
                [.. removed.Where(each => each.LinkId == linkId).Select(each => new CalendarMarkKey(CalendarMarks.Task, each.TaskId, CalendarMarks.AllowDelete, at))],
                cancellation);
        }
    }

    /// <summary>Paired tasks a link has in scope before and not after (not left out: their events stay anyway).</summary>
    private static List<(string LinkId, string TaskId)> TakenOff(Context context, IReadOnlyList<string> ids, Dictionary<string, JsonObject> before,
        Dictionary<string, JsonObject> after) =>
        [.. from link in context.Synced
            from id in ids
            where context.Paired[link.Id].Contains(id) && !context.LeftOut[link.Id].Contains(id)
                && InScope(context, link, id, before.GetValueOrDefault(id)) && !InScope(context, link, id, after.GetValueOrDefault(id))
            select (link.Id, id)];

    /// <summary>Unpaired tasks a link has out of scope before and in scope after: it makes their events.</summary>
    private static List<(string LinkId, string TaskId)> PutOn(Context context, IReadOnlyList<string> ids, Dictionary<string, JsonObject> before,
        Dictionary<string, JsonObject> after) =>
        [.. from link in context.Synced
            from id in ids
            where !context.Paired[link.Id].Contains(id) && !context.LeftOut[link.Id].Contains(id)
                && !InScope(context, link, id, before.GetValueOrDefault(id)) && InScope(context, link, id, after.GetValueOrDefault(id))
            select (link.Id, id)];

    /// <summary>Whether a task belongs on a synced calendar, as a run decides it: live, tagged, dated.</summary>
    private static bool InScope(Context context, CalendarLink link, string id, JsonObject? doc)
    {
        if (doc is null || doc["deletedAt"] is not null || link.TagId is not { } tag || !CalendarSync.IsTagged(doc, tag)) return false;
        try
        {
            return CalendarMapping.EventOf(doc, new EventMarker(context.Mine, id), context.Zone) is not null;
        }
        catch (Exception error) when (error is InvalidOperationException or FormatException or ArgumentException)
        {
            // A shared task's writer can store any JSON; a date that doesn't read is no date (Security N7).
            return false;
        }
    }

    /// <summary>The tasks as the action would leave them, for the scope check.</summary>
    private static Dictionary<string, JsonObject> Predict(Plan plan, Target target, Dictionary<string, JsonObject> before)
    {
        var after = new Dictionary<string, JsonObject>(before, StringComparer.Ordinal);
        var doc = before[target.TaskId];
        switch (plan.Action)
        {
            case "retag":
                after[target.TaskId] = WithTags(doc, target.RowTags.Where(tag => tag != plan.NewTag).Select(tag => (tag, false)).Append((plan.NewTag!, true)));
                break;
            case "remove":
                after[target.TaskId] = WithTags(doc, target.RowTags.Select(tag => (tag, false)));
                break;
            case "add":
                after[target.TaskId] = WithTags(doc, target.RowTags.Select(tag => (tag, true)));
                break;
            case "delete":
                foreach (var (id, each) in before)
                {
                    var gone = (JsonObject)each.DeepClone();
                    gone["deletedAt"] = "deleted";
                    after[id] = gone;
                }
                break;
        }
        return after;
    }

    private static JsonObject WithTags(JsonObject doc, IEnumerable<(string Tag, bool In)> changes)
    {
        var copy = (JsonObject)doc.DeepClone();
        if (copy["tags"] is not JsonObject set) copy["tags"] = set = new JsonObject();
        foreach (var (tag, isIn) in changes) set[tag] = new JsonObject { ["in"] = isIn, ["hlc"] = "" };
        return copy;
    }

    /// <summary>The edit itself, as the person. 200 changed, 204 nothing to change, 4xx refused or gone.</summary>
    private async Task<int> WriteAsync(Plan plan, Target target, JsonObject doc, CancellationToken cancellation)
    {
        var userId = plan.Context.UserId;
        var id = target.TaskId;
        switch (plan.Action)
        {
            case "retag":
                return await writes.SetTagsAsync(userId, id, [.. target.RowTags.Where(tag => tag != plan.NewTag).Select(tag => (tag, false)), (plan.NewTag!, true)], cancellation);
            case "remove":
                return await writes.SetTagsAsync(userId, id, [.. target.RowTags.Select(tag => (tag, false))], cancellation);
            case "add":
                return await writes.SetTagsAsync(userId, id, [.. target.RowTags.Select(tag => (tag, true))], cancellation);
            case "delete":
                if (doc["deletedAt"] is not null) return StatusCodes.Status204NoContent;
                return Changed(Status(await writes.DeleteAsync(userId, id, cancellation)));
            case "move":
                if (Text(doc["listId"]) == plan.ListId) return StatusCodes.Status204NoContent;
                return Changed(Status(await writes.UpdateTaskAsync(userId, id, new JsonObject { ["listId"] = plan.ListId }, cancellation)));
            case "complete":
                if (CalendarSync.IsClosed(doc)) return StatusCodes.Status204NoContent;
                return Changed(Status(await writes.CompleteAsync(userId, id, "done", cancellation)));
            default:
                return StatusCodes.Status400BadRequest;
        }
    }

    /// <summary>What Undo needs for one task: the clocks the action wrote, and what was there before.</summary>
    private static UndoTask? UndoOf(Plan plan, string id, JsonObject before, JsonObject after)
    {
        switch (plan.Action)
        {
            case "retag" or "remove" or "add":
                var tags = (after["tags"] as JsonObject ?? new JsonObject()).Select(pair => pair.Key)
                    .Where(tag => CalendarSync.IsTagged(before, tag) != CalendarSync.IsTagged(after, tag))
                    .Select(tag => new UndoTag(tag, CalendarSync.IsTagged(before, tag), ElementClock(after, "tags", tag))).ToList();
                return tags.Count > 0 ? new UndoTask(id, TagsOp, Tags: tags) : null;
            case "delete":
                return new UndoTask(id, DeletedOp, Hlc: FieldClock(after, "deletedAt"));
            case "move":
                // Its place too: the parent and section it had (its order comes back as the list's last).
                return Text(before["listId"]) is { } list
                    ? new UndoTask(id, ListOp, Was: list, Hlc: FieldClock(after, "listId"), Parent: Text(before["parentId"]), Section: Text(before["sectionId"]))
                    : null;
            default:
                return null;
        }
    }

    /// <summary>The action checked and its rows or tasks found; a problem when it can't be done.</summary>
    private async Task<(Plan? Plan, IResult? Problem)> PlanAsync(string userId, CalendarMassAction request, CancellationToken cancellation)
    {
        if (request.Action is not { } action || !Actions.Contains(action)) return (null, CalendarEndpoints.Refuse(400, "invalid_action", "no such mass action"));
        await sharing.Loaded.WaitAsync(cancellation);
        var context = await ContextAsync(userId, cancellation);
        var index = sharing.Index;
        switch (action)
        {
            case "retag" when CalendarEndpoints.TagProblem(request.TagId, userId, sharing) is { } problem:
                return (null, problem);
            case "move" when request.ListId is null || CalendarEndpoints.ListProblem(request.ListId, userId, sharing) is not null:
                return (null, CalendarEndpoints.Refuse(400, "unknown_list", "no list with this id you may add to"));
        }
        var plan = new Plan { Context = context, Action = action, NewTag = request.TagId, ListId = request.ListId };

        if (action == "add")
        {
            if (request.LinkId is null || !context.Links.TryGetValue(request.LinkId, out var link) || link.Mode != CalendarModes.Sync || link.TagId is not { } tag)
            {
                return (null, CalendarEndpoints.Refuse(400, "invalid_link", "pick one of your synced calendars"));
            }
            if ((request.ListId is null) == (request.TaskIds is null)) return (null, CalendarEndpoints.Refuse(400, "invalid_selection", "send a list or task ids"));
            if (request.TaskIds is { Count: > MostTargets }) return (null, TooMany());
            IEnumerable<string> ids;
            if (request.ListId is { } list)
            {
                if (index.LiveDocOf(list, "lists") is null || !index.Viewers(list).Contains(userId)) return (null, CalendarEndpoints.Refuse(400, "unknown_list", "no list with this id that you can see"));
                ids = (await entities.VisibleIdsAsync(userId, "tasks", false, cancellation)).Where(id => Text(index.DocOf(id)?["listId"]) == list);
            }
            else ids = request.TaskIds!.Distinct(StringComparer.Ordinal);
            foreach (var id in ids)
            {
                // Open tasks only, not on the calendar yet: a done one has nothing to put on a calendar.
                if (index.LiveDocOf(id, "tasks") is not { } doc || !index.Viewers(id).Contains(userId) || CalendarSync.IsClosed(doc)) plan.Skipped++;
                else if (await entities.GetAsync(id, cancellation) is { Collection: "tasks" } stored && CalendarSync.IsTagged(stored.Doc, tag)) plan.Skipped++;
                else plan.Tasks.Add(new Target(id, link.Id, [tag]));
            }
            if (plan.Tasks.Count > MostTargets) return (null, TooMany());
            return (plan, null);
        }

        if ((request.Ids is null) == (request.Filter is null)) return (null, CalendarEndpoints.Refuse(400, "invalid_selection", "send row ids or a filter"));
        if (request.Ids is { Count: > MostTargets }) return (null, TooMany());
        if (request.Filter?.Problem() is { } filterProblem) return (null, filterProblem);
        var rows = await CalendarManagerEndpoints.RowsAsync(userId, store, engine, instance, entities, sharing, time, cancellation);
        List<CalendarManagerItem> chosen;
        if (request.Ids is { } wanted)
        {
            var named = wanted.ToHashSet(StringComparer.Ordinal);
            chosen = [.. rows.Where(row => named.Contains(row.Id))];
            // A row id that isn't one of theirs (or is gone) is passed by.
            plan.Skipped += named.Count - chosen.Select(row => row.Id).Distinct(StringComparer.Ordinal).Count();
        }
        else chosen = [.. rows.Where(request.Filter!.Matches)];
        if (chosen.Count > MostTargets) return (null, TooMany());

        if (action == "hide")
        {
            foreach (var row in chosen)
            {
                if (row.State == "shown") plan.Shown.Add(row);
                else plan.Skipped++;
            }
            return (plan, null);
        }
        bool Mine(CalendarManagerItem row) =>
            row.Section == "synced" && row.TaskId is { } id && index.LiveDocOf(id, "tasks") is not null && index.Viewers(id).Contains(userId);
        if (action == "leave_out")
        {
            foreach (var row in chosen)
            {
                if (Mine(row) && row.State != "left_out") plan.LeaveOut.Add((row.LinkId, row.TaskId!));
                else plan.Skipped++;
            }
            return (plan, null);
        }
        var taskRows = chosen.Where(Mine).ToList();
        plan.Skipped += chosen.Count - taskRows.Count;
        var chosenTasks = taskRows.Select(row => row.TaskId!).ToHashSet(StringComparer.Ordinal);
        foreach (var group in taskRows.GroupBy(row => row.TaskId!, StringComparer.Ordinal))
        {
            // A subtask whose parent (at any depth) is chosen too goes with it when moved, trashed or
            // completed: done on its own first, a move would take it out from under its parent (Dev 1 1b E5).
            if (action is "move" or "delete" or "complete" && HasChosenAncestor(group.Key, chosenTasks)) continue;
            plan.Tasks.Add(new Target(group.Key, group.First().LinkId, [.. group.Select(row => row.TagId).OfType<string>().Distinct(StringComparer.Ordinal)]));
        }
        return (plan, null);
    }

    private bool HasChosenAncestor(string taskId, IReadOnlySet<string> chosen)
    {
        var index = sharing.Index;
        var seen = new HashSet<string>(StringComparer.Ordinal) { taskId };
        for (var at = Text(index.DocOf(taskId)?["parentId"]); at is not null && seen.Add(at); at = Text(index.DocOf(at)?["parentId"]))
        {
            if (chosen.Contains(at)) return true;
        }
        return false;
    }

    private async Task<Context> ContextAsync(string userId, CancellationToken cancellation)
    {
        var links = (await store.LinksAsync(userId, cancellation)).ToDictionary(each => each.Id, StringComparer.Ordinal);
        var synced = links.Values.Where(each => each.Mode == CalendarModes.Sync && each.TagId is not null).ToList();
        var paired = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        var leftOut = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        foreach (var link in synced)
        {
            paired[link.Id] = (await store.ItemsAsync(link.Id, cancellation)).Select(each => each.TaskId).OfType<string>().ToHashSet(StringComparer.Ordinal);
            leftOut[link.Id] = (await store.MarksAsync(link.Id, cancellation)).Where(each => each.Mark == CalendarMarks.LeftOut)
                .Select(each => each.SubjectId).ToHashSet(StringComparer.Ordinal);
        }
        return new Context
        {
            UserId = userId,
            Mine = await instance.GetAsync(cancellation),
            Zone = await engine.ZoneAsync(userId, cancellation),
            Links = links,
            Synced = synced,
            Paired = paired,
            LeftOut = leftOut,
        };
    }

    /// <summary>The task, and for a delete or complete its live subtasks at any depth, which go with it.</summary>
    private IReadOnlyList<string> Family(string action, string taskId)
    {
        if (action is not ("delete" or "complete")) return [taskId];
        var index = sharing.Index;
        var found = new List<string> { taskId };
        var seen = new HashSet<string>(StringComparer.Ordinal) { taskId };
        for (var at = 0; at < found.Count; at++)
        {
            foreach (var (child, _) in index.LiveChildrenOf(found[at]))
            {
                if (seen.Add(child)) found.Add(child);
            }
        }
        return found;
    }

    private async Task<Dictionary<string, JsonObject>> DocsAsync(IReadOnlyList<string> ids, CancellationToken cancellation) =>
        (await entities.GetManyAsync(ids, cancellation)).Where(each => each.Collection == "tasks").ToDictionary(each => each.Id, each => each.Doc, StringComparer.Ordinal);

    private CalendarHistoryEntry Entry(string userId, string batchId, string linkId, string action, JsonObject summary, UndoData? undo)
    {
        var hasUndo = undo is not null && (undo.Tasks.Count > 0 || undo.Marks.Count > 0 || undo.Hidden.Count > 0);
        return new CalendarHistoryEntry(Ids.NewUlid(time), batchId, userId, linkId, CalendarHistoryKinds.Action, action, summary.ToJsonString(),
            hasUndo ? CalendarJson.ToJson(undo) : null, time.GetUtcNow());
    }

    /// <summary>Now, to the millisecond the store keeps, so a mark removed "as old as" its time matches.</summary>
    private DateTimeOffset Now() => DateTimeOffset.FromUnixTimeMilliseconds(time.GetUtcNow().ToUnixTimeMilliseconds());

    private static IResult TooMany() => CalendarEndpoints.Refuse(400, "too_many", $"at most {MostTargets} rows or tasks in one action");

    private static int Status(IResult result) => result is IStatusCodeHttpResult { StatusCode: { } code } ? code : StatusCodes.Status200OK;

    /// <summary>A write that went through counts as changed (TaskWrites answers 200 or 204 alike).</summary>
    private static int Changed(int status) => status is >= 200 and < 300 ? StatusCodes.Status200OK : status;

    private static string? FieldClock(JsonObject doc, string field) => Text((doc["_hlc"] as JsonObject)?[field]);

    private static string? ElementClock(JsonObject doc, string field, string element) => Text(((doc[field] as JsonObject)?[element] as JsonObject)?["hlc"]);

    private static string? Text(JsonNode? node) => node is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;
}
