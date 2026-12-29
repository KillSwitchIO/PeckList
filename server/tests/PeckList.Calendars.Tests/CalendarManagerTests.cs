using System.Text.Json.Nodes;
using PeckList.Core.Calendars;

namespace PeckList.Calendars.Tests;

/// <summary>
/// The engine's side of the sync manager (spec: PL-134, Sync Manager): marks, requests, the delete
/// guard, pause, keeping items across Off (F17) and the run history.
/// </summary>
public sealed class CalendarManagerTests : IAsyncLifetime
{
    private CalendarRig rig = null!;

    public async ValueTask InitializeAsync() => rig = await CalendarRig.StartAsync();

    public async ValueTask DisposeAsync() => await rig.DisposeAsync();

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private RemoteEvent OnlyEvent() => Assert.Single(rig.Fake.Events(rig.CalendarId));

    private async Task<IReadOnlyList<CalendarMark>> MarksAsync() => await rig.Calendars.MarksAsync(rig.LinkId, Token);

    private async Task<CalendarLink> LinkAsync() => (await rig.Calendars.LinkAsync(rig.LinkId, Token))!;

    [Fact]
    public async Task A_left_out_task_and_its_event_go_their_own_ways_until_it_is_included_again()
    {
        var id = await rig.AddTaskAsync("Dentist", CalendarRig.At("2026-11-30T09:00", "2026-11-30T10:00"));
        await rig.RunAsync();
        var made = OnlyEvent();

        await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.LeftOut);
        rig.Time.Advance(TimeSpan.FromMinutes(1));
        await rig.EditTaskAsync(id, new JsonObject { ["title"] = "Dentist, check-up" });
        var leftOut = await rig.RunAsync();
        await rig.UntagAsync(id);
        var untagged = await rig.RunAsync();

        Assert.Equal(0, leftOut.EventsUpdated + untagged.EventsDeleted);
        Assert.Equal(made.Etag, OnlyEvent().Etag);

        // Tagged again and included: the remembered pair merges what changed while it was left out.
        await rig.EditTaskAsync(id, new JsonObject { ["tags"] = new JsonObject { [CalendarRig.Tag] = new JsonObject { ["in"] = true, ["hlc"] = rig.Clock.Next() } } });
        await rig.Calendars.SaveMarksAsync(rig.LinkId, [], [new CalendarMarkKey(CalendarMarks.Task, id, CalendarMarks.LeftOut, rig.Time.Now)], Token);
        await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.Retry);
        var included = await rig.RunAsync();

        Assert.Equal(1, included.EventsUpdated);
        Assert.Equal(0, included.EventsCreated);
        Assert.Equal("Dentist, check-up", OnlyEvent().Data.Summary);
        Assert.Empty(await MarksAsync());
    }

    [Fact]
    public async Task A_left_out_tasks_event_deleted_on_the_calendar_leaves_the_task_alone()
    {
        var id = await rig.AddTaskAsync("Dentist", CalendarRig.Day("2026-11-30"));
        await rig.RunAsync();
        await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.LeftOut);

        rig.Fake.Remove(rig.CalendarId, OnlyEvent().Id);
        var run = await rig.RunAsync();

        Assert.Equal(0, run.TasksTrashed);
        Assert.Null((await rig.TaskAsync(id))!["deletedAt"]);
        Assert.Empty(await rig.Calendars.ItemsAsync(rig.LinkId, Token));
    }

    [Fact]
    public async Task Unpair_leaves_the_event_to_the_calendar_without_our_marker_and_include_makes_a_new_one()
    {
        var id = await rig.AddTaskAsync("Dentist", CalendarRig.Day("2026-11-30"));
        await rig.RunAsync();
        var old = OnlyEvent();

        // What the Unpair action writes: the task left out, and the pair to forget.
        await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.LeftOut);
        await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.Unpair, new JsonObject { ["eventId"] = old.Id });
        await rig.RunAsync();

        Assert.Null(OnlyEvent().Data.Marker);
        Assert.Null(Assert.Single(await rig.Calendars.ItemsAsync(rig.LinkId, Token)).TaskId);

        await rig.EditTaskAsync(id, new JsonObject { ["title"] = "Dentist, check-up" });
        Assert.Equal(0, (await rig.RunAsync()).EventsCreated);

        await rig.Calendars.SaveMarksAsync(rig.LinkId, [], [new CalendarMarkKey(CalendarMarks.Task, id, CalendarMarks.LeftOut, rig.Time.Now)], Token);
        await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.Retry);
        var included = await rig.RunAsync();

        Assert.Equal(1, included.EventsCreated);
        Assert.Equal(2, rig.Fake.Events(rig.CalendarId).Count);
        Assert.Equal("Dentist", rig.Fake.Event(rig.CalendarId, old.Id)!.Data.Summary);
    }

    [Fact]
    public async Task An_unpaired_event_edited_on_the_calendar_stays_the_calendars_and_makes_no_second_task()
    {
        // Dev 1 D1: with our marker stripped, the event read as any event of the person's, in the window.
        var id = await rig.AddTaskAsync("Dentist", CalendarRig.Day("2026-12-04"));
        await rig.RunAsync();
        var old = OnlyEvent();
        await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.LeftOut);
        await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.Unpair, new JsonObject { ["eventId"] = old.Id });
        await rig.RunAsync();

        rig.Time.Advance(TimeSpan.FromMinutes(1));
        rig.Fake.Edit(rig.CalendarId, old.Id, data => data with { Summary = "Dentist, moved" });
        var edited = await rig.RunAsync();

        Assert.Equal(0, edited.TasksCreated);
        Assert.Equal([id], (await rig.TasksAsync()).Select(each => (string)each["id"]!));
        Assert.Null(OnlyEvent().Data.Marker);
        // Import anyway still can make a task of it, if the person asks.
        Assert.Contains(await MarksAsync(), mark => mark.SubjectId == old.Id && mark.Mark == CalendarMarks.Skipped);
    }

    [Fact]
    public async Task A_task_asked_for_that_is_gone_from_the_store_keeps_its_event()
    {
        // Dev 1 D4: not there is no proof it was deleted, and a delete here would pass the guard uncounted.
        var id = await rig.AddTaskAsync("Dentist", CalendarRig.Day("2026-12-04"));
        await rig.RunAsync();
        await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.Retry);
        await using (var connection = await rig.Database.OpenAsync(Token))
        {
            await using var command = connection.CreateCommand();
            command.CommandText = $"DELETE FROM entities WHERE id = '{id}'";
            await command.ExecuteNonQueryAsync(Token);
        }

        var run = await rig.RunAsync();

        Assert.Equal(0, run.EventsDeleted);
        Assert.Equal(id, OnlyEvent().Data.Marker?.TaskId);
    }

    [Fact]
    public async Task An_allow_delete_on_a_task_found_on_the_calendar_still_is_forgotten_and_its_later_delete_is_counted()
    {
        // Security 1b M1: a removal undone (or the tag put back) before the run leaves the marks behind.
        var ids = new List<string>();
        for (var n = 1; n <= 21; n++) ids.Add(await rig.AddTaskAsync($"Task {n}", CalendarRig.Day("2026-12-04")));
        await rig.RunAsync();
        foreach (var id in ids) await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.AllowDelete);
        rig.Time.Advance(TimeSpan.FromMinutes(1));
        foreach (var id in ids) await rig.EditTaskAsync(id, new JsonObject { ["notes"] = "still here" });

        var kept = await rig.RunAsync();

        Assert.Equal(0, kept.EventsDeleted);
        Assert.DoesNotContain(await MarksAsync(), mark => mark.Mark == CalendarMarks.AllowDelete);
        foreach (var id in ids) await rig.EditTaskAsync(id, new JsonObject { ["deletedAt"] = rig.Clock.Now() });
        var trashed = await rig.RunAsync();
        Assert.NotNull(trashed.Guard);
        Assert.Equal(21, rig.Fake.Events(rig.CalendarId).Count);
    }

    [Fact]
    public async Task Clean_up_leaves_the_events_another_link_on_the_same_calendar_pairs_even_while_it_is_off()
    {
        // Dev 1 1b E3: the person's other account on the same calendar, Off with its items kept (F17).
        await rig.AddTaskAsync("Dentist", CalendarRig.Day("2026-12-04"));
        await rig.RunAsync();
        await rig.Calendars.SaveLinkAsync(CalendarRig.NewLink("link2", rig.CalendarId, CalendarRig.Tag) with
        {
            CalendarAccountId = "acct2",
            Mode = CalendarModes.Off,
            TagId = null,
            ItemsTagId = CalendarRig.Tag,
        }, Token);
        var item = Assert.Single(await rig.Calendars.ItemsAsync(rig.LinkId, Token));
        await rig.Calendars.SaveItemsAsync("link2", [item with { LinkId = "link2" }], [], Token);

        var count = await rig.Engine.CleanupAsync(await LinkAsync(), delete: false, Token);

        Assert.Equal((0, 1), (count.Events, count.KeptOthers));
    }

    [Fact]
    public async Task A_refused_create_needs_attention_and_retry_sends_it_again()
    {
        var id = await rig.AddTaskAsync("Dentist", CalendarRig.Day("2026-11-30"));
        rig.Fake.RefuseCreates();

        var refused = await rig.RunAsync();

        Assert.Equal(1, refused.EventsRefused);
        var attention = await rig.AttentionAsync(id);
        Assert.Equal(CalendarMarks.Refused, attention?.Reason);
        Assert.Contains("calendar_forbidden", attention!.DataJson!, StringComparison.Ordinal);

        rig.Fake.RefuseCreates(false);
        await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.Retry);
        var retried = await rig.RunAsync();

        Assert.Equal(1, retried.EventsCreated);
        Assert.Empty(await MarksAsync());
    }

    [Fact]
    public async Task A_skipped_event_never_becomes_a_task_and_import_anyway_makes_a_past_one_a_task()
    {
        var skipped = rig.Fake.Seed(rig.CalendarId, new EventData("Team lunch", "", CalendarTime.Date("2026-12-02"), CalendarTime.Date("2026-12-03")));
        var past = rig.Fake.Seed(rig.CalendarId, new EventData("Old party", "", CalendarTime.Date("2026-11-01"), CalendarTime.Date("2026-11-02")));
        // Unticked in the review before the first run.
        await rig.MarkAsync(CalendarMarks.Event, skipped.Id, CalendarMarks.Skipped);

        var first = await rig.RunAsync();
        rig.Fake.Edit(rig.CalendarId, skipped.Id, data => data with { Summary = "Team lunch, moved" });
        var changed = await rig.RunAsync();

        Assert.Equal(0, first.TasksCreated + changed.TasksCreated);
        Assert.Empty(await rig.TasksAsync());

        await rig.MarkAsync(CalendarMarks.Event, past.Id, CalendarMarks.Import);
        var imported = await rig.RunAsync();

        Assert.Equal(1, imported.TasksCreated);
        Assert.Equal("Old party", (string?)Assert.Single(await rig.TasksAsync())["title"]);
        Assert.NotNull(rig.Fake.Event(rig.CalendarId, past.Id)!.Data.Marker);
        Assert.Equal([skipped.Id], (await MarksAsync()).Select(each => each.SubjectId));
    }

    [Theory]
    [InlineData(ForeignReasons.NotOrganizer)]
    [InlineData(ForeignReasons.Birthday)]
    public async Task Import_anyway_never_takes_an_event_that_isnt_the_persons(string reason)
    {
        // Security M1: making the task would write our marker onto someone else's event.
        var invite = rig.Fake.Seed(rig.CalendarId, new EventData("Kim's party", "", CalendarTime.Date("2026-12-05"), CalendarTime.Date("2026-12-06")), foreignReason: reason);
        await rig.RunAsync();
        var etag = rig.Fake.Event(rig.CalendarId, invite.Id)!.Etag;

        await rig.MarkAsync(CalendarMarks.Event, invite.Id, CalendarMarks.Import);
        var run = await rig.RunAsync();

        Assert.Equal(0, run.TasksCreated + run.EventsUpdated);
        Assert.Empty(await rig.TasksAsync());
        Assert.Equal(etag, rig.Fake.Event(rig.CalendarId, invite.Id)!.Etag);
    }

    [Fact]
    public async Task An_event_with_a_repeat_peckList_cant_hold_makes_a_task_that_needs_attention()
    {
        rig.Fake.Seed(rig.CalendarId, new EventData("Book club", "", CalendarTime.Date("2026-12-01"), CalendarTime.Date("2026-12-02"), RRule: "FREQ=MONTHLY;BYDAY=TU;BYSETPOS=1"));

        await rig.RunAsync();

        var task = Assert.Single(await rig.TasksAsync());
        Assert.Equal(CalendarMarks.RepeatUnsupported, (await rig.AttentionAsync((string)task["id"]!))?.Reason);
    }

    private async Task<List<string>> SyncedTasksAsync(int count)
    {
        var ids = new List<string>();
        for (var index = 0; index < count; index++) ids.Add(await rig.AddTaskAsync($"Task {index}", CalendarRig.Day("2026-12-01")));
        await rig.RunAsync();
        Assert.Equal(count, rig.Fake.Events(rig.CalendarId).Count);
        return ids;
    }

    [Fact]
    public async Task A_run_that_would_delete_more_than_twenty_events_pauses_the_link_and_writes_nothing_until_allowed_once()
    {
        var ids = await SyncedTasksAsync(21);
        foreach (var id in ids) await rig.EditTaskAsync(id, new JsonObject { ["deletedAt"] = rig.Clock.Now() });

        var guarded = await rig.RunAsync();

        Assert.Equal((21, 0), (guarded.Guard?.Events, guarded.Guard?.Tasks));
        Assert.Equal(21, rig.Fake.Events(rig.CalendarId).Count);
        var link = await LinkAsync();
        Assert.Equal(CalendarPause.DeleteGuard, link.PauseReason);
        Assert.Equal(21, CalendarJson.FromJson<CalendarGuard>(link.PauseDetail)!.EventIds.Count);
        Assert.True((await rig.RunAsync()).Skipped);
        Assert.Equal(CalendarHistoryKinds.Guard, Assert.Single(await rig.Calendars.HistoryAsync(CalendarRig.Ben, null, null, 10, Token), each => each.Action == CalendarHistoryKinds.Guard).Action);

        await rig.Calendars.ResumeLinkAsync(rig.LinkId, allowDeletes: true, Token);
        var allowed = await rig.RunAsync();

        Assert.Equal(21, allowed.EventsDeleted);
        Assert.Empty(rig.Fake.Events(rig.CalendarId));
        Assert.False((await LinkAsync()).AllowDeletes);
    }

    [Fact]
    public async Task Allow_once_is_used_up_by_a_run_that_fails_and_the_retry_is_guarded_again()
    {
        // Security M2.
        var ids = await SyncedTasksAsync(21);
        foreach (var id in ids) await rig.EditTaskAsync(id, new JsonObject { ["deletedAt"] = rig.Clock.Now() });
        Assert.NotNull((await rig.RunAsync()).Guard);
        await rig.Calendars.ResumeLinkAsync(rig.LinkId, allowDeletes: true, Token);

        rig.Fake.FailNext(new CalendarProblem(CalendarProblemKind.Unavailable, "calendar_unreachable", "the service answered 503"));
        Assert.Equal("calendar_unreachable", (await rig.RunAsync()).Problem);
        Assert.False((await LinkAsync()).AllowDeletes);

        // Past the failure's wait, the retry is guarded again.
        rig.Time.Advance(TimeSpan.FromMinutes(5));
        var retried = await rig.RunAsync();
        Assert.NotNull(retried.Guard);
        Assert.Equal(21, rig.Fake.Events(rig.CalendarId).Count);
    }

    [Fact]
    public async Task Twenty_deletes_go_through_and_deletes_the_person_asked_for_are_not_counted()
    {
        var ids = await SyncedTasksAsync(25);
        // Five removed by the person's own action (Remove from calendar), which marks them.
        foreach (var id in ids.Take(5)) await rig.MarkAsync(CalendarMarks.Task, id, CalendarMarks.AllowDelete);
        foreach (var id in ids) await rig.UntagAsync(id);

        var run = await rig.RunAsync();

        Assert.Null(run.Guard);
        Assert.Equal(25, run.EventsDeleted);
        Assert.Empty(await MarksAsync());
    }

    [Fact]
    public async Task A_run_that_would_trash_more_than_twenty_tasks_pauses_the_link()
    {
        await SyncedTasksAsync(21);
        foreach (var remote in rig.Fake.Events(rig.CalendarId).ToList()) rig.Fake.Remove(rig.CalendarId, remote.Id);

        var guarded = await rig.RunAsync();

        Assert.Equal((0, 21), (guarded.Guard?.Events, guarded.Guard?.Tasks));
        Assert.Equal(21, (await rig.TasksAsync()).Count);
        Assert.Equal(CalendarPause.DeleteGuard, (await LinkAsync()).PauseReason);
    }

    [Fact]
    public async Task A_paused_link_runs_nothing_and_resuming_merges_what_changed_meanwhile()
    {
        var id = await rig.AddTaskAsync("Dentist", CalendarRig.Day("2026-11-30"));
        await rig.RunAsync();
        await rig.Calendars.PauseLinkAsync(await LinkAsync(), CalendarPause.Person, null, rig.Time.Now, anyUse: true, Token);

        rig.Time.Advance(TimeSpan.FromMinutes(1));
        await rig.EditTaskAsync(id, new JsonObject { ["title"] = "Dentist, check-up" });
        rig.Fake.Edit(rig.CalendarId, OnlyEvent().Id, data => data with { Description = "Bring the card" });
        Assert.True((await rig.RunAsync()).Skipped);
        Assert.Equal("Dentist", OnlyEvent().Data.Summary);

        await rig.Calendars.ResumeLinkAsync(rig.LinkId, allowDeletes: false, Token);
        var resumed = await rig.RunAsync();

        Assert.Equal(0, resumed.EventsCreated);
        Assert.Equal("Dentist, check-up", OnlyEvent().Data.Summary);
        Assert.Equal("Bring the card", (string?)(await rig.TaskAsync(id))!["notes"]);
    }

    [Theory]
    [InlineData("calendar delete")]
    [InlineData("task trashed")]
    public async Task Deletes_made_while_off_carry_across_when_it_syncs_again_with_the_same_tag(string change)
    {
        // QA F17's focus: Off keeps the items, so on again with the same tag the pairs merge as usual.
        var id = await rig.AddTaskAsync("Choir", CalendarRig.At("2026-12-03T19:00", "2026-12-03T21:00"), recurrence: "FREQ=WEEKLY");
        await rig.RunAsync();
        var link = await LinkAsync();
        await rig.Calendars.SaveLinkAsync(link with { Mode = CalendarModes.Off, TagId = null, ItemsTagId = CalendarRig.Tag }, Token);

        if (change == "calendar delete") rig.Fake.Remove(rig.CalendarId, OnlyEvent().Id);
        else await rig.EditTaskAsync(id, new JsonObject { ["deletedAt"] = rig.Clock.Now() });
        Assert.True((await rig.RunAsync()).Skipped);

        await rig.Calendars.SaveLinkAsync((await LinkAsync()) with { Mode = CalendarModes.Sync, TagId = CalendarRig.Tag, ItemsTagId = null }, Token);
        var back = await rig.RunAsync();

        Assert.Empty(rig.Fake.Events(rig.CalendarId));
        Assert.NotNull((await rig.TaskAsync(id))!["deletedAt"]);
        Assert.Equal(change == "calendar delete" ? (0, 1) : (1, 0), (back.EventsDeleted, back.TasksTrashed));
    }

    [Fact]
    public async Task A_run_that_changed_something_goes_in_the_history_with_its_titles_and_a_quiet_one_does_not()
    {
        await rig.AddTaskAsync("Dentist", CalendarRig.Day("2026-11-30"));
        rig.Fake.Seed(rig.CalendarId, new EventData("Team lunch", "", CalendarTime.Date("2026-12-02"), CalendarTime.Date("2026-12-03")));

        await rig.RunAsync();
        await rig.RunAsync();

        var entry = Assert.Single(await rig.Calendars.HistoryAsync(CalendarRig.Ben, rig.LinkId, null, 10, Token));
        var summary = JsonNode.Parse(entry.SummaryJson)!;
        Assert.Equal((1, 1), ((int)summary["eventsCreated"]!, (int)summary["tasksCreated"]!));
        Assert.Equal(["Dentist", "Team lunch"], summary["titles"]!.AsArray().Select(each => (string)each!).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task Skip_reasons_come_from_the_adapter()
    {
        var birthday = rig.Fake.Seed(rig.CalendarId, new EventData("Kim", "", CalendarTime.Date("2026-12-05"), CalendarTime.Date("2026-12-06")), foreignReason: ForeignReasons.Birthday);

        await rig.RunAsync();

        var item = Assert.Single(await rig.Calendars.ItemsAsync(rig.LinkId, Token));
        Assert.Equal(ForeignReasons.Birthday, CalendarJson.ReadEvent(item.EventJson).ForeignReason);
        Assert.Equal(birthday.Id, item.EventId);
    }

    [Fact]
    public void An_item_stored_before_the_reasons_reads_as_someone_elses_invitation()
    {
        var stored = CalendarJson.Write(new RemoteEvent("e1", "\"1\"", new EventData("Party", "", CalendarTime.Date("2026-12-05"), null), DateTimeOffset.UnixEpoch))
            .Replace("\"foreignReason\":null", "\"foreign\":true", StringComparison.Ordinal);

        var read = CalendarJson.ReadEvent(stored);

        Assert.Equal(ForeignReasons.NotOrganizer, read.ForeignReason);
        Assert.DoesNotContain("\"foreign\"", CalendarJson.Write(read), StringComparison.Ordinal);
    }
}
