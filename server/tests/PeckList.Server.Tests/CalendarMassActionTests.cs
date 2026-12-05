using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using PeckList.Core.Calendars;
using PeckList.Core.Storage;
using PeckList.Server.Calendars;

namespace PeckList.Server.Tests;

/// <summary>The sync manager's mass actions and their Undo (PL-134, Sync Manager), over HTTP against the fake calendar service.</summary>
public sealed partial class CalendarEndpointTests
{
    /// <summary>Ben with <paramref name="count"/> tagged tasks "Task 1".. (days ahead), synced to a calendar, first run done.</summary>
    private async Task<(HttpClient Client, string UserId, string LinkId, string CalendarId)> ManyAsync(WebApplicationFactory<Program> server, int count)
    {
        var (client, userId) = await SignIn(server, "ben");
        await WorkspaceAsync(client, userId, "B");
        await PushAsync(client, [.. Enumerable.Range(1, count).Select(n => ("tasks", Entity($"BT{n:D2}", userId, TaskFields($"Task {n}", Day(n), "BTAG"))))]);
        var account = await ConnectAsync(client);
        var linkId = LinkOf(account);
        var calendarId = (await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(linkId, Token))!.RemoteId;
        await UseAsync(client, linkId, new { mode = "sync", tagId = "BTAG" });
        return (client, userId, linkId, calendarId);
    }

    private static async Task<JsonObject> ActAsync(HttpClient client, object request, string path = "/api/calendars/manager/actions")
    {
        var answer = await client.PostAsJsonAsync(path, request, Token);
        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        return (await answer.Content.ReadFromJsonAsync<JsonObject>(Token))!;
    }

    private static async Task<JsonObject> UndoAsync(HttpClient client, string batchId)
    {
        var answer = await client.PostAsync($"/api/calendars/manager/history/{batchId}/undo", null, Token);
        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        return (await answer.Content.ReadFromJsonAsync<JsonObject>(Token))!;
    }

    private static async Task<JsonObject> TaskAsync(WebApplicationFactory<Program> server, string id) =>
        (await server.Services.GetRequiredService<IEntityStore>().GetAsync(id, Token))!.Doc;

    private static bool Tagged(JsonObject task, string tag) => CalendarSync.IsTagged(task, tag);

    [Fact]
    public async Task Deleting_past_the_guard_previews_the_count_trashes_the_tasks_and_deletes_their_events_and_Undo_brings_them_back()
    {
        await using var server = Server();
        var (client, userId, linkId, calendarId) = await ManyAsync(server, 25);
        Assert.Equal(25, fake.Events(calendarId).Count);
        var request = new { action = "delete", filter = new { link = linkId, section = "synced" } };

        var preview = await ActAsync(client, request, "/api/calendars/manager/actions/preview");
        Assert.Equal((25, 25, false), ((int)preview["changes"]!, (int)preview["deleteCount"]!, (bool)preview["tagUnsynced"]!));
        var calendar = Assert.Single(preview["calendars"]!.AsArray())!;
        Assert.Equal(("Personal", 25, 0), ((string)calendar["calendar"]!, (int)calendar["deletes"]!, (int)calendar["creates"]!));
        // A preview writes nothing.
        Assert.Null((await TaskAsync(server, "BT01"))["deletedAt"]);

        // Confirmed without the preview's count, or after more tasks came into the filter: refused, nothing deleted (Dev 1 1b E1).
        var unconfirmed = await client.PostAsJsonAsync("/api/calendars/manager/actions", request, Token);
        Assert.Equal(HttpStatusCode.Conflict, unconfirmed.StatusCode);
        await PushAsync(client, ("tasks", Entity("BT26", userId, TaskFields("Task 26", Day(26), "BTAG"))));
        (await client.PostAsync($"/api/calendars/{linkId}/sync", null, Token)).EnsureSuccessStatusCode();
        await SettledAsync(client, linkId);
        var grown = await client.PostAsJsonAsync("/api/calendars/manager/actions", new { request.action, request.filter, expectedDeletes = 25 }, Token);
        Assert.Equal(HttpStatusCode.Conflict, grown.StatusCode);
        var refusal = (await grown.Content.ReadFromJsonAsync<JsonObject>(Token))!;
        Assert.Equal(("changed_since_preview", 26), ((string)refusal["error"]!, (int)refusal["preview"]!["deleteCount"]!));
        Assert.Null((await TaskAsync(server, "BT01"))["deletedAt"]);

        var done = await ActAsync(client, new { request.action, request.filter, expectedDeletes = 26 });
        Assert.Equal((26, 0, 26), ((int)done["changed"]!, (int)done["refused"]!, (int)done["deleteCount"]!));
        var settled = await SettledAsync(client, linkId);
        // More than 20 deletes, and no guard pause: the person asked for these.
        Assert.Null(settled["pausedAt"]);
        Assert.Empty(fake.Events(calendarId));
        Assert.NotNull((await TaskAsync(server, "BT25"))["deletedAt"]);
        Assert.DoesNotContain(await server.Services.GetRequiredService<ICalendarStore>().MarksAsync(linkId, Token), mark => mark.Mark == CalendarMarks.AllowDelete);

        var entry = (await client.GetFromJsonAsync<JsonObject>("/api/calendars/manager/history", Token))!["entries"]!.AsArray()
            .Single(each => (string)each!["kind"]! == "action")!;
        Assert.Equal(("delete", true, 26), ((string)entry["action"]!, (bool)entry["canUndo"]!, (int)entry["summary"]!["deletes"]!));
        Assert.Equal((string)done["batchId"]!, (string)entry["batchId"]!);

        var (kim, _) = await SignIn(server, "kim");
        Assert.Equal(HttpStatusCode.NotFound, (await kim.PostAsync($"/api/calendars/manager/history/{(string)done["batchId"]!}/undo", null, Token)).StatusCode);

        var undone = await UndoAsync(client, (string)done["batchId"]!);
        Assert.Equal((26, 0), ((int)undone["undone"]!, (int)undone["notUndone"]!));
        await SettledAsync(client, linkId);
        Assert.Null((await TaskAsync(server, "BT01"))["deletedAt"]);
        Assert.Equal(26, fake.Events(calendarId).Count);
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/calendars/manager/history/{(string)done["batchId"]!}/undo", null, Token)).StatusCode);
        var history = (await client.GetFromJsonAsync<JsonObject>("/api/calendars/manager/history", Token))!["entries"]!.AsArray();
        Assert.False((bool)history.Single(each => (string)each!["action"]! == "delete")!["canUndo"]!);
        Assert.Equal((string)done["batchId"]!, (string?)history.Single(each => (string)each!["action"]! == "undo")!["summary"]!["of"]);
    }

    [Fact]
    public async Task Retag_to_a_tag_no_calendar_uses_says_so_and_Remove_keeps_the_task_and_Undo_skips_what_was_edited_since()
    {
        await using var server = Server();
        var (client, userId, linkId, calendarId) = await ManyAsync(server, 2);
        await PushAsync(client, ("tags", Entity("BTAG2", userId, new JsonObject { ["name"] = "work", ["color"] = "#33AA66", ["order"] = "a1" })));
        var rows = await RowsAsync(client);
        var first = (string)Row(rows, "Task 1")["id"]!;
        var second = (string)Row(rows, "Task 2")["id"]!;

        var preview = await ActAsync(client, new { action = "retag", ids = new[] { first }, tagId = "BTAG2" }, "/api/calendars/manager/actions/preview");
        Assert.Equal((1, true), ((int)preview["deleteCount"]!, (bool)preview["tagUnsynced"]!));
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/api/calendars/manager/actions", new { action = "retag", ids = new[] { first }, tagId = "KTAG" }, Token)).StatusCode);

        var retag = await ActAsync(client, new { action = "retag", ids = new[] { first }, tagId = "BTAG2", expectedDeletes = 1 });
        var remove = await ActAsync(client, new { action = "remove", ids = new[] { second }, expectedDeletes = 1 });
        Assert.Equal((1, 1), ((int)retag["changed"]!, (int)remove["changed"]!));
        await SettledAsync(client, linkId);
        var task1 = await TaskAsync(server, "BT01");
        Assert.True(!Tagged(task1, "BTAG") && Tagged(task1, "BTAG2"));
        var task2 = await TaskAsync(server, "BT02");
        Assert.True(!Tagged(task2, "BTAG") && task2["deletedAt"] is null);
        Assert.Empty(fake.Events(calendarId));

        // The tag set again on another device since the retag: that task's Undo is left alone.
        var later = $"{DateTime.UtcNow.AddMinutes(1):yyyy-MM-ddTHH:mm:ss.fff}Z-0000-dev1";
        var edited = Entity("BT01", userId, TaskFields("Task 1", Day(1), "BTAG2"));
        edited["tags"] = new JsonObject
        {
            ["BTAG"] = new JsonObject { ["in"] = false, ["hlc"] = later },
            ["BTAG2"] = new JsonObject { ["in"] = true, ["hlc"] = later },
        };
        await PushAsync(client, ("tasks", edited));
        var kept = await UndoAsync(client, (string)retag["batchId"]!);
        Assert.Equal((0, 1), ((int)kept["undone"]!, (int)kept["notUndone"]!));
        var back = await UndoAsync(client, (string)remove["batchId"]!);
        Assert.Equal((1, 0), ((int)back["undone"]!, (int)back["notUndone"]!));
        await SettledAsync(client, linkId);
        Assert.True(Tagged(await TaskAsync(server, "BT02"), "BTAG"));
        Assert.Equal(["Task 2"], fake.Events(calendarId).Select(each => each.Data.Summary));
    }

    [Fact]
    public async Task A_shared_task_the_person_may_only_view_is_counted_refused_and_its_event_stays()
    {
        await using var server = Server();
        var (client, userId, linkId, calendarId) = await ManyAsync(server, 1);
        var (kim, kimId) = await SignIn(server, "kim");
        await server.BefriendAsync(userId, kimId);
        // Kim's shared list with Ben as an editor, who adds her task to his calendar.
        await PushAsync(kim,
            ("lists", Entity("KSH", kimId, new JsonObject { ["name"] = "Chores", ["visibility"] = "shared", ["isInbox"] = false, ["order"] = "a0" })),
            ("listMembers", Entity("KM1", kimId, new JsonObject { ["listId"] = "KSH", ["principal"] = $"user:{userId}", ["role"] = "editor" })),
            ("tasks", Entity("KT1", kimId, TaskFields("Bins", Day(3), "KTAG", "KSH"))));
        Assert.Equal(1, (int)(await ActAsync(client, new { action = "add", linkId, taskIds = new[] { "KT1" } }))["changed"]!);
        await SettledAsync(client, linkId);
        Assert.Equal(2, fake.Events(calendarId).Count);
        // Then she makes him a viewer.
        var viewer = Entity("KM1", kimId, new JsonObject { ["listId"] = "KSH", ["principal"] = $"user:{userId}", ["role"] = "viewer" });
        viewer["_hlc"]!["role"] = $"{DateTime.UtcNow.AddSeconds(1):yyyy-MM-ddTHH:mm:ss.fff}Z-0000-dev1";
        await PushAsync(kim, ("listMembers", viewer));

        // Both events counted in the confirm: the sharing rules decide only when it runs.
        var done = await ActAsync(client, new { action = "delete", filter = new { link = linkId }, expectedDeletes = 2 });

        Assert.Equal((1, 1, 1), ((int)done["changed"]!, (int)done["refused"]!, (int)done["deleteCount"]!));
        await SettledAsync(client, linkId);
        Assert.Null((await TaskAsync(server, "KT1"))["deletedAt"]);
        Assert.Equal(["Bins"], fake.Events(calendarId).Select(each => each.Data.Summary));
        Assert.DoesNotContain(await server.Services.GetRequiredService<ICalendarStore>().MarksAsync(linkId, Token), mark => mark.SubjectId == "KT1");
    }

    [Fact]
    public async Task Add_tags_a_lists_open_tasks_and_move_complete_and_leave_out_each_undo()
    {
        await using var server = Server();
        var (client, userId, linkId, calendarId) = await ManyAsync(server, 1);
        var plain = TaskFields("Plain", Day(4), "BTAG");
        plain["tags"] = new JsonObject();
        var done = TaskFields("Done", Day(5), "BTAG");
        done["tags"] = new JsonObject();
        done["status"] = "done";
        var sub = TaskFields("Plain's step", null, "BTAG");
        sub["tags"] = new JsonObject();
        sub["parentId"] = "BP1";
        await PushAsync(client, ("tasks", Entity("BP1", userId, plain)), ("tasks", Entity("BP2", userId, done)), ("tasks", Entity("BP3", userId, sub)),
            ("lists", Entity("BLIST2", userId, new JsonObject { ["name"] = "Errands", ["visibility"] = "private", ["isInbox"] = false, ["order"] = "a1" })));

        var added = await ActAsync(client, new { action = "add", linkId, listId = "BINBOX" });
        // Plain and its step (undated: tagged, no event); BT01 has the tag already, and Done is closed.
        Assert.Equal((2, 2), ((int)added["changed"]!, (int)added["skipped"]!));
        await SettledAsync(client, linkId);
        Assert.True(Tagged(await TaskAsync(server, "BP1"), "BTAG"));
        Assert.False(Tagged(await TaskAsync(server, "BP2"), "BTAG"));
        Assert.Equal(2, fake.Events(calendarId).Count);

        var rows = await RowsAsync(client);
        var task1 = (string)Row(rows, "Task 1")["id"]!;
        var moved = await ActAsync(client, new { action = "move", ids = new[] { task1 }, listId = "BLIST2" });
        var completed = await ActAsync(client, new { action = "complete", ids = new[] { (string)Row(rows, "Plain")["id"]! } });
        var leftOut = await ActAsync(client, new { action = "leave_out", ids = new[] { task1 } });
        Assert.Equal("BLIST2", (string?)(await TaskAsync(server, "BT01"))["listId"]);
        Assert.Equal("done", (string?)(await TaskAsync(server, "BP1"))["status"]);
        Assert.Equal("left_out", (string?)Row(await RowsAsync(client), "Task 1")["state"]);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/api/calendars/manager/actions", new { action = "move", ids = new[] { task1 } }, Token)).StatusCode);

        Assert.Equal("done", (string?)(await TaskAsync(server, "BP3"))["status"]);

        // Complete closed the subtask with it, and Undo opens both.
        foreach (var (batch, count) in new[] { (moved, 1), (completed, 2), (leftOut, 1) }) Assert.Equal(count, (int)(await UndoAsync(client, (string)batch["batchId"]!))["undone"]!);
        Assert.Equal("BINBOX", (string?)(await TaskAsync(server, "BT01"))["listId"]);
        Assert.Equal("open", (string?)(await TaskAsync(server, "BP1"))["status"]);
        Assert.Equal("open", (string?)(await TaskAsync(server, "BP3"))["status"]);
        Assert.Equal("synced", (string?)Row(await RowsAsync(client), "Task 1")["state"]);

        // Undo of Add takes the tag off again and deletes the event it made, guard or not.
        Assert.Equal(2, (int)(await UndoAsync(client, (string)added["batchId"]!))["undone"]!);
        await SettledAsync(client, linkId);
        Assert.False(Tagged(await TaskAsync(server, "BP1"), "BTAG"));
        Assert.Equal(["Task 1"], fake.Events(calendarId).Select(each => each.Data.Summary));
    }

    [Fact]
    public async Task A_parent_and_its_subtask_chosen_together_count_once_and_move_and_come_back_together()
    {
        // Dev 1 1b E1 (counts) and E5 (the tree kept, and put back by Undo).
        await using var server = Server();
        var (client, userId, _, _) = await ManyAsync(server, 1);
        var step = TaskFields("Task 1, step", Day(2), "BTAG");
        step["parentId"] = "BT01";
        await PushAsync(client, ("tasks", Entity("BS01", userId, step)),
            ("lists", Entity("BLIST2", userId, new JsonObject { ["name"] = "Errands", ["visibility"] = "private", ["isInbox"] = false, ["order"] = "a1" })));
        // The push's run pairs the subtask in the background: wait for both rows to be synced.
        var rows = await RowsAsync(client);
        for (var tries = 0; rows.Count(row => (string)row!["state"]! == "synced") < 2; tries++)
        {
            if (tries == 400) throw new TimeoutException("the subtask never synced");
            await Task.Delay(25, Token);
            rows = await RowsAsync(client);
        }
        var both = new[] { (string)Row(rows, "Task 1")["id"]!, (string)Row(rows, "Task 1, step")["id"]! };

        var preview = await ActAsync(client, new { action = "delete", ids = both }, "/api/calendars/manager/actions/preview");
        Assert.Equal(2, (int)preview["changes"]!);
        Assert.Equal((int)preview["deleteCount"]!, rows.Count(row => (string)row!["state"]! == "synced"));

        var moved = await ActAsync(client, new { action = "move", ids = both, listId = "BLIST2" });
        Assert.Equal(("BLIST2", "BLIST2", "BT01"),
            ((string)(await TaskAsync(server, "BT01"))["listId"]!, (string)(await TaskAsync(server, "BS01"))["listId"]!, (string?)(await TaskAsync(server, "BS01"))["parentId"]));

        Assert.Equal(1, (int)(await UndoAsync(client, (string)moved["batchId"]!))["undone"]!);
        Assert.Equal(("BINBOX", "BINBOX", "BT01"),
            ((string)(await TaskAsync(server, "BT01"))["listId"]!, (string)(await TaskAsync(server, "BS01"))["listId"]!, (string?)(await TaskAsync(server, "BS01"))["parentId"]));
    }

    [Fact]
    public async Task Hide_takes_shown_events_only_and_the_selection_is_checked()
    {
        await using var server = Server();
        var (client, userId) = await SignIn(server, "ben");
        await WorkspaceAsync(client, userId, "B");
        var account = await ConnectAsync(client);
        var linkId = LinkOf(account);
        var calendarId = (await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(linkId, Token))!.RemoteId;
        fake.Seed(calendarId, new EventData("Concert", "", CalendarTime.Date(Day(2)), CalendarTime.Date(Day(3))));
        fake.Seed(calendarId, new EventData("Market", "", CalendarTime.Date(Day(4)), CalendarTime.Date(Day(5))));
        await UseAsync(client, linkId, new { mode = "show" });

        var hidden = await ActAsync(client, new { action = "hide", filter = new { section = "calendar" } });
        Assert.Equal(2, (int)hidden["changed"]!);
        var items = await server.Services.GetRequiredService<ICalendarStore>().ItemsAsync(linkId, Token);
        Assert.All(items, item => Assert.True(HiddenMarks.Read(item.HiddenJson).All));
        Assert.Equal(2, (int)(await ActAsync(client, new { action = "complete", filter = new { section = "calendar" } }))["skipped"]!);

        Assert.Equal(2, (int)(await UndoAsync(client, (string)hidden["batchId"]!))["undone"]!);
        Assert.All(await server.Services.GetRequiredService<ICalendarStore>().ItemsAsync(linkId, Token), item => Assert.False(HiddenMarks.Read(item.HiddenJson).All));

        foreach (var bad in new object[]
        {
            new { action = "explode", filter = new { } },
            new { action = "hide" },
            new { action = "hide", ids = new[] { "x" }, filter = new { } },
            new { action = "hide", filter = new { state = "lost" } },
            new { action = "add", linkId, listId = "BINBOX" },
        })
        {
            Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/api/calendars/manager/actions", bad, Token)).StatusCode);
        }
    }

    [Fact]
    public async Task The_review_lists_what_syncing_would_do_and_its_unticked_choices_hold_from_the_first_run()
    {
        await using var server = Server();
        var (client, userId) = await SignIn(server, "ben");
        await WorkspaceAsync(client, userId, "B");
        var untagged = TaskFields("Untagged", Day(2), "BTAG");
        untagged["tags"] = new JsonObject();
        await PushAsync(client, ("tasks", Entity("BTASK1", userId, TaskFields("Dentist", Day(7), "BTAG"))),
            ("tasks", Entity("BTASK2", userId, TaskFields("Packing", Day(5), "BTAG"))), ("tasks", Entity("BTASK3", userId, untagged)));
        var account = await ConnectAsync(client);
        var linkId = LinkOf(account);
        var calendarId = (await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(linkId, Token))!.RemoteId;
        fake.Seed(calendarId, new EventData("Team lunch", "", CalendarTime.Date(Day(3)), CalendarTime.Date(Day(4))));
        var concert = fake.Seed(calendarId, new EventData("Concert", "", CalendarTime.Date(Day(4)), CalendarTime.Date(Day(5))));
        fake.Seed(calendarId, new EventData("Old party", "", CalendarTime.Date(Day(-7)), CalendarTime.Date(Day(-6))));
        fake.Seed(calendarId, new EventData("Kim's birthday", "", CalendarTime.Date(Day(9)), CalendarTime.Date(Day(10))), foreignReason: ForeignReasons.Birthday);
        fake.Seed(calendarId, new EventData("Elsewhere", "", CalendarTime.Date(Day(6)), CalendarTime.Date(Day(7)), Marker: new EventMarker("another-server", "XTASK")));

        var review = (await client.GetFromJsonAsync<JsonObject>($"/api/calendars/{linkId}/review?tagId=BTAG", Token))!;

        Assert.Equal(["Dentist", "Packing"], review["create"]!.AsArray().Select(each => (string)each!["title"]!).Order());
        Assert.Equal(["Concert", "Team lunch"], review["import"]!.AsArray().Select(each => (string)each!["title"]!).Order());
        Assert.Equal([("Elsewhere", "other_server"), ("Kim's birthday", "birthday")],
            review["skip"]!.AsArray().Select(each => ((string)each!["title"]!, (string)each!["reason"]!)).Order());
        Assert.Equal((2, 2, 2, 1), ((int)review["createCount"]!, (int)review["importCount"]!, (int)review["skipCount"]!, (int)review["past"]!));
        Assert.DoesNotContain(fake.Events(calendarId), each => each.Data.Summary == "Dentist");

        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync($"/api/calendars/{linkId}", new { mode = "off", leaveOut = new[] { "BTASK2" } }, Token)).StatusCode);
        await UseAsync(client, linkId, new { mode = "sync", tagId = "BTAG", leaveOut = new[] { "BTASK2" }, skip = new[] { concert.Id } });

        Assert.Equal(["Concert", "Dentist", "Elsewhere", "Kim's birthday", "Old party", "Team lunch"], fake.Events(calendarId).Select(each => each.Data.Summary).Order());
        var rows = await RowsAsync(client);
        Assert.Equal("left_out", (string?)Row(rows, "Packing")["state"]);
        Assert.Equal("synced", (string?)Row(rows, "Team lunch")["state"]);
        Assert.Equal(("skipped", "skipped"), ((string)Row(rows, "Concert")["state"]!, (string)Row(rows, "Concert")["reason"]!));
        // Opened again from the manager: the choices stand, and what is paired isn't listed again.
        var again = (await client.GetFromJsonAsync<JsonObject>($"/api/calendars/{linkId}/review?tagId=BTAG", Token))!;
        Assert.Empty(again["create"]!.AsArray());
        Assert.Empty(again["import"]!.AsArray());
        Assert.Contains(again["skip"]!.AsArray(), each => (string)each!["title"]! == "Concert" && (string)each["reason"]! == "skipped");
        Assert.Equal(2, (int)again["pairs"]!);

        var (kim, _) = await SignIn(server, "kim");
        Assert.Equal(HttpStatusCode.NotFound, (await kim.GetAsync($"/api/calendars/{linkId}/review?tagId=BTAG", Token)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync($"/api/calendars/{linkId}/review?tagId=KTAG", Token)).StatusCode);
    }

    [Fact]
    public async Task Clean_up_turns_the_calendar_off_and_deletes_only_the_events_PeckList_made_for_the_persons_tasks()
    {
        await using var server = Server();
        var mine = await server.Services.GetRequiredService<CalendarInstance>().GetAsync(Token);
        var (client, _, linkId, calendarId) = await SyncedAsync(server, calendarId =>
        {
            fake.Seed(calendarId, new EventData("Team lunch", "", CalendarTime.Date(Day(3)), CalendarTime.Date(Day(4))));
            fake.Seed(calendarId, new EventData("Old party", "", CalendarTime.Date(Day(-7)), CalendarTime.Date(Day(-6))));
        });
        // Made by this server for a task that is gone since (put there after the run, which would import it).
        fake.Seed(calendarId, new EventData("Long gone", "", CalendarTime.Date(Day(8)), CalendarTime.Date(Day(9)), Marker: new EventMarker(mine, "GONE1")));
        // Team lunch became a task, and carries the marker too now: the person's own event, kept.
        Assert.NotNull(fake.Events(calendarId).Single(each => each.Data.Summary == "Team lunch").Data.Marker);

        var count = (await client.GetFromJsonAsync<JsonObject>($"/api/calendars/{linkId}/cleanup", Token))!;
        Assert.Equal((1, 1, 1, 0), ((int)count["events"]!, (int)count["keptFromCalendar"]!, (int)count["keptMissing"]!, (int)count["keptOthers"]!));
        Assert.Equal(4, fake.Events(calendarId).Count);

        var (kim, _) = await SignIn(server, "kim");
        Assert.Equal(HttpStatusCode.NotFound, (await kim.PostAsync($"/api/calendars/{linkId}/cleanup", null, Token)).StatusCode);

        var answer = await client.PostAsync($"/api/calendars/{linkId}/cleanup", null, Token);
        Assert.Equal(HttpStatusCode.Accepted, answer.StatusCode);
        var settled = await SettledAsync(client, linkId);

        Assert.Equal("off", (string?)settled["mode"]);
        Assert.Null(settled["keptTagId"]);
        Assert.Equal(["Long gone", "Old party", "Team lunch"], fake.Events(calendarId).Select(each => each.Data.Summary).Order());
        Assert.Empty(await server.Services.GetRequiredService<ICalendarStore>().ItemsAsync(linkId, Token));
        var entry = (await client.GetFromJsonAsync<JsonObject>("/api/calendars/manager/history", Token))!["entries"]!.AsArray()
            .Single(each => (string)each!["action"]! == "cleanup")!;
        Assert.Equal((1, 0), ((int)entry["summary"]!["deleted"]!, (int)entry["summary"]!["failed"]!));

        // Each one takes the run lane: limited as Sync now is (Security 1b M2).
        var statuses = new List<HttpStatusCode>();
        for (var tries = 0; tries < CalendarEndpoints.SyncsPerWindow + 1; tries++) statuses.Add((await client.PostAsync($"/api/calendars/{linkId}/cleanup", null, Token)).StatusCode);
        Assert.Contains(HttpStatusCode.TooManyRequests, statuses);
    }
}
