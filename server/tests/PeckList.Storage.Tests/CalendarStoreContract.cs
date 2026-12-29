using PeckList.Core.Calendars;
using PeckList.Storage.Sql;

namespace PeckList.Storage.Tests;

/// <summary>What every <see cref="ICalendarStore"/> adapter must do (PL-134).</summary>
public abstract class CalendarStoreContract : IAsyncLifetime
{
    protected ICalendarStore Store { get; private set; } = null!;

    protected abstract Task<ICalendarStore> CreateAsync();

    public async ValueTask InitializeAsync() => Store = await CreateAsync();

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private static readonly DateTimeOffset Monday = new(2026, 11, 23, 8, 0, 0, TimeSpan.Zero);

    private static CalendarAccount Account(string id, string person, int minute = 0) =>
        new(id, person, "caldav", "sam", "https://calendar.example.com", "sam", "enc:secret", CalendarAccount.Ok, null, Monday.AddMinutes(minute));

    private static CalendarLink Link(string id, string account, string person, string mode = CalendarModes.Sync, string remote = "/cal/1/") =>
        new(id, account, person, remote, "Personal", "#3366FF", false, mode, "tag1", null, false, null, 0, null, null, null, null, 0, null);

    private static CalendarItem Item(string link, string eventId, string? task = "task1") =>
        new(link, eventId, task, "\"1\"", "{}", "{}", null, Monday);

    [Fact]
    public async Task An_account_reads_back_as_saved_and_a_save_replaces_it()
    {
        await Store.SaveAccountAsync(Account("a1", "ben"), Token);
        await Store.SaveAccountAsync(Account("a1", "ben") with { Secret = "enc:new", Status = CalendarAccount.AuthFailed, Problem = "calendar_auth_failed" }, Token);

        var read = await Store.AccountAsync("a1", Token);

        Assert.Equal(Account("a1", "ben") with { Secret = "enc:new", Status = CalendarAccount.AuthFailed, Problem = "calendar_auth_failed" }, read);
    }

    [Fact]
    public async Task A_persons_accounts_and_links_are_theirs_alone()
    {
        await Store.SaveAccountAsync(Account("a1", "ben", 1), Token);
        await Store.SaveAccountAsync(Account("a2", "ben", 2), Token);
        await Store.SaveAccountAsync(Account("a3", "kim"), Token);
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        await Store.SaveLinkAsync(Link("l2", "a3", "kim"), Token);

        Assert.Equal(["a1", "a2"], (await Store.AccountsAsync("ben", Token)).Select(each => each.Id));
        Assert.Equal(["l1"], (await Store.LinksAsync("ben", Token)).Select(each => each.Id));
    }

    [Fact]
    public async Task A_link_reads_back_with_its_channel_and_times()
    {
        var link = Link("l1", "a1", "ben") with
        {
            ReadOnly = true,
            MadeByPeckList = true,
            ListId = "list1",
            SyncToken = "token-7",
            TaskCursor = 1234567890123,
            Channel = new PushChannel("ch1", "res1", Monday.AddDays(7)),
            ChannelTokenHash = "hash",
            SyncedAt = Monday,
            Problem = "calendar_unreachable",
            Failures = 3,
            NextAttempt = Monday.AddMinutes(4),
        };

        await Store.SaveLinkAsync(link, Token);

        Assert.Equal(link, await Store.LinkAsync("l1", Token));
    }

    [Fact]
    public async Task A_link_is_found_by_its_push_channel_and_only_by_it()
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben") with { Channel = new PushChannel("ch1", "res1", Monday.AddDays(7)), ChannelTokenHash = "hash" }, Token);
        await Store.SaveLinkAsync(Link("l2", "a1", "ben", CalendarModes.Show, "/2/"), Token);

        Assert.Equal("l1", (await Store.LinkByChannelAsync("ch1", Token))?.Id);
        Assert.Null(await Store.LinkByChannelAsync("ch2", Token));
        Assert.Null(await Store.LinkByChannelAsync("", Token));
    }

    [Fact]
    public async Task Only_links_in_use_are_active()
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben", CalendarModes.Off, "/1/"), Token);
        await Store.SaveLinkAsync(Link("l2", "a1", "ben", CalendarModes.Show, "/2/"), Token);
        await Store.SaveLinkAsync(Link("l3", "a1", "ben", CalendarModes.Sync, "/3/"), Token);

        Assert.Equal(["l2", "l3"], (await Store.ActiveLinksAsync(Token)).Select(each => each.Id));
    }

    [Fact]
    public async Task Items_are_put_and_removed_together()
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        await Store.SaveItemsAsync("l1", [Item("l1", "e1"), Item("l1", "e2", null)], [], Token);
        await Store.SaveItemsAsync("l1", [Item("l1", "e2", "task2") with { Etag = "\"2\"", HiddenJson = "[\"2026-11-03\"]" }], ["e1"], Token);

        var items = await Store.ItemsAsync("l1", Token);

        Assert.Equal([Item("l1", "e2", "task2") with { Etag = "\"2\"", HiddenJson = "[\"2026-11-03\"]" }], items);
    }

    [Fact]
    public async Task Deleting_an_account_takes_its_links_and_items_and_nothing_else()
    {
        await Store.SaveAccountAsync(Account("a1", "ben"), Token);
        await Store.SaveAccountAsync(Account("a2", "ben"), Token);
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        await Store.SaveLinkAsync(Link("l2", "a2", "ben"), Token);
        await Store.SaveItemsAsync("l1", [Item("l1", "e1")], [], Token);
        await Store.SaveItemsAsync("l2", [Item("l2", "e1")], [], Token);

        await Store.DeleteAccountAsync("a1", Token);

        Assert.Null(await Store.AccountAsync("a1", Token));
        Assert.Null(await Store.LinkAsync("l1", Token));
        Assert.Empty(await Store.ItemsAsync("l1", Token));
        Assert.Single(await Store.ItemsAsync("l2", Token));
    }

    [Fact]
    public async Task Removing_a_person_takes_everything_of_theirs()
    {
        await Store.SaveAccountAsync(Account("a1", "ben"), Token);
        await Store.SaveAccountAsync(Account("a2", "kim"), Token);
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        await Store.SaveLinkAsync(Link("l2", "a2", "kim"), Token);
        await Store.SaveItemsAsync("l1", [Item("l1", "e1")], [], Token);

        await Store.RemoveUserAsync("ben", Token);

        Assert.Empty(await Store.AccountsAsync("ben", Token));
        Assert.Empty(await Store.ItemsAsync("l1", Token));
        Assert.NotNull(await Store.LinkAsync("l2", Token));
    }

    [Fact]
    public async Task Clearing_a_links_items_and_deleting_a_link()
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        await Store.SaveItemsAsync("l1", [Item("l1", "e1"), Item("l1", "e2")], [], Token);

        await Store.ClearItemsAsync("l1", Token);
        Assert.Empty(await Store.ItemsAsync("l1", Token));

        await Store.SaveItemsAsync("l1", [Item("l1", "e3")], [], Token);
        await Store.DeleteLinkAsync("l1", Token);
        Assert.Null(await Store.LinkAsync("l1", Token));
        Assert.Empty(await Store.ItemsAsync("l1", Token));
    }

    [Fact]
    public async Task Items_never_outlive_their_link()
    {
        await Store.SaveItemsAsync("gone", [Item("gone", "e1")], [], Token);

        Assert.Empty(await Store.ItemsAsync("gone", Token));
    }

    [Fact]
    public async Task A_runs_writes_never_bring_back_an_account_or_link_that_is_gone()
    {
        var link = Link("l1", "a1", "ben") with { SyncToken = "t1", SyncedAt = Monday };

        Assert.False(await Store.UpdateAccountStatusAsync("a1", CalendarAccount.AuthFailed, "calendar_auth_failed", Token));
        Assert.False(await Store.UpdateAccountSecretAsync("a1", "enc:new", Token));
        Assert.False(await Store.UpdateLinkRunAsync(link, Token));
        Assert.False(await Store.UpdateLinkChannelAsync("l1", new PushChannel("ch1", "res1", Monday), "hash", Token));
        Assert.False(await Store.SaveRunItemsAsync(link, [Item("l1", "e1")], [], Token));
        // A run still going when its calendar is deleted or removed (Dev 1 2b Q1): its pause, marks and
        // history write nothing either.
        Assert.False(await Store.PauseLinkAsync(link, CalendarPause.Gone, null, Monday, anyUse: true, Token));
        Assert.False(await Store.SaveMarksAsync("l1", [Mark("l1", "t1", CalendarMarks.LeftOut)], [], Token));
        Assert.False(await Store.SaveRunAsync(link, [Item("l1", "e1")], [], [Mark("l1", "t1", CalendarMarks.LeftOut)], [], Token));
        await Store.AddHistoryAsync([Entry("h1", "l1", "ben", 1)], Token);
        Assert.Empty(await Store.HistoryAsync("ben", null, null, 10, Token));
        Assert.Empty(await Store.MarksAsync("l1", Token));

        Assert.Null(await Store.AccountAsync("a1", Token));
        Assert.Null(await Store.LinkAsync("l1", Token));
        Assert.Empty(await Store.ItemsAsync("l1", Token));
    }

    [Fact]
    public async Task A_runs_writes_change_only_their_own_columns_of_an_account_and_link_that_are_there()
    {
        await Store.SaveAccountAsync(Account("a1", "ben"), Token);
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        var run = Link("l1", "a1", "ben") with
        {
            Name = "Renamed by the run",
            ListId = "list9",
            SyncToken = "t1",
            TaskCursor = 42,
            SyncedAt = Monday,
            Problem = "calendar_refused",
            Failures = 2,
            NextAttempt = Monday.AddMinutes(4),
        };

        Assert.True(await Store.UpdateAccountStatusAsync("a1", CalendarAccount.AuthFailed, "calendar_auth_failed", Token));
        Assert.True(await Store.UpdateAccountSecretAsync("a1", "enc:new", Token));
        Assert.True(await Store.UpdateLinkRunAsync(run, Token));
        Assert.True(await Store.UpdateLinkChannelAsync("l1", new PushChannel("ch1", "res1", Monday), "hash", Token));
        Assert.True(await Store.SaveRunItemsAsync(run, [Item("l1", "e1")], [], Token));

        Assert.Equal(Account("a1", "ben") with { Secret = "enc:new", Status = CalendarAccount.AuthFailed, Problem = "calendar_auth_failed" },
            await Store.AccountAsync("a1", Token));
        Assert.Equal(Link("l1", "a1", "ben") with
        {
            SyncToken = "t1",
            TaskCursor = 42,
            SyncedAt = Monday,
            Problem = "calendar_refused",
            Failures = 2,
            NextAttempt = Monday.AddMinutes(4),
            Channel = new PushChannel("ch1", "res1", Monday),
            ChannelTokenHash = "hash",
        }, await Store.LinkAsync("l1", Token));
        Assert.Single(await Store.ItemsAsync("l1", Token));
    }

    [Fact]
    public async Task A_run_of_a_shown_calendar_with_no_tag_writes_its_record_and_items()
    {
        var shown = Link("l1", "a1", "ben") with { Mode = CalendarModes.Show, TagId = null };
        await Store.SaveLinkAsync(shown, Token);

        Assert.True(await Store.SaveRunItemsAsync(shown, [Item("l1", "e1", null)], [], Token));
        Assert.True(await Store.UpdateLinkRunAsync(shown with { SyncToken = "t1", SyncedAt = Monday }, Token));

        Assert.Equal(Monday, (await Store.LinkAsync("l1", Token))!.SyncedAt);
        Assert.Single(await Store.ItemsAsync("l1", Token));
    }

    [Theory]
    [InlineData(CalendarModes.Show, "tag1")]
    [InlineData(CalendarModes.Sync, "tag2")]
    [InlineData(CalendarModes.Sync, null)]
    public async Task A_run_of_a_use_since_changed_writes_neither_its_record_nor_its_items(string mode, string? tag)
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben") with { Mode = mode, TagId = tag }, Token);
        var ran = Link("l1", "a1", "ben") with { SyncToken = "t1", SyncedAt = Monday };

        Assert.False(await Store.UpdateLinkRunAsync(ran, Token));
        Assert.False(await Store.SaveRunItemsAsync(ran, [Item("l1", "e1")], [], Token));

        var stored = (await Store.LinkAsync("l1", Token))!;
        Assert.Null(stored.SyncToken);
        Assert.Null(stored.SyncedAt);
        Assert.Empty(await Store.ItemsAsync("l1", Token));
    }

    private static CalendarMark Mark(string link, string subject, string mark, int minute = 0, string kind = CalendarMarks.Task, string? data = null) =>
        new(link, kind, subject, mark, mark == CalendarMarks.Attention ? CalendarMarks.Refused : null, data, Monday.AddMinutes(minute));

    private static CalendarHistoryEntry Entry(string id, string link, string person, int minute, string batch = "") =>
        new(id, batch == "" ? id : batch, person, link, CalendarHistoryKinds.Run, CalendarHistoryKinds.Run, "{\"eventsCreated\":1,\"titles\":[\"Dentist\"]}", null,
            Monday.AddMinutes(minute));

    [Fact]
    public async Task A_links_pause_and_kept_tag_read_back_as_saved()
    {
        var link = Link("l1", "a1", "ben") with
        {
            Mode = CalendarModes.Off,
            TagId = null,
            PausedAt = Monday,
            PauseReason = CalendarPause.DeleteGuard,
            PauseDetail = "{\"events\":38}",
            AllowDeletes = true,
            ItemsTagId = "tag1",
        };

        await Store.SaveLinkAsync(link, Token);

        Assert.Equal(link, await Store.LinkAsync("l1", Token));
    }

    [Fact]
    public async Task A_guard_pauses_only_the_use_its_run_went_by_and_resuming_clears_it()
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben") with { TagId = "tag2" }, Token);

        // The run went by tag1; the person has since chosen tag2.
        Assert.False(await Store.PauseLinkAsync(Link("l1", "a1", "ben"), CalendarPause.DeleteGuard, "{}", Monday, cancellation: Token));
        Assert.Null((await Store.LinkAsync("l1", Token))!.PausedAt);

        Assert.True(await Store.PauseLinkAsync(Link("l1", "a1", "ben"), CalendarPause.Person, null, Monday, anyUse: true, Token));
        var paused = (await Store.LinkAsync("l1", Token))!;
        Assert.Equal((Monday, CalendarPause.Person), (paused.PausedAt!.Value, paused.PauseReason));

        Assert.True(await Store.ResumeLinkAsync("l1", allowDeletes: true, Token));
        var resumed = (await Store.LinkAsync("l1", Token))!;
        Assert.Equal((null, null, null, true), (resumed.PausedAt, resumed.PauseReason, resumed.PauseDetail, resumed.AllowDeletes));

        await Store.ClearAllowDeletesAsync("l1", Token);
        Assert.False((await Store.LinkAsync("l1", Token))!.AllowDeletes);
        Assert.False(await Store.ResumeLinkAsync("gone", allowDeletes: false, Token));
    }

    [Fact]
    public async Task Marks_are_put_and_removed_together_and_a_removal_spares_a_newer_mark()
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        Assert.True(await Store.SaveMarksAsync("l1",
            [Mark("l1", "t1", CalendarMarks.LeftOut), Mark("l1", "t1", CalendarMarks.Retry, 1), Mark("l1", "e1", CalendarMarks.Skipped, kind: CalendarMarks.Event),
                Mark("l1", "t2", CalendarMarks.Pair, data: "{\"eventId\":\"e9\"}")], [], Token));

        // The retry was asked for again at minute 5, after a run read it at minute 1: it stays.
        Assert.True(await Store.SaveMarksAsync("l1", [Mark("l1", "t1", CalendarMarks.Retry, 5)], [], Token));
        Assert.True(await Store.SaveMarksAsync("l1", [Mark("l1", "t2", CalendarMarks.Attention, 6)],
            [new CalendarMarkKey(CalendarMarks.Task, "t1", CalendarMarks.Retry, Monday.AddMinutes(1)), new CalendarMarkKey(CalendarMarks.Task, "t2", CalendarMarks.Pair, Monday)],
            Token));

        Assert.Equal(
            [Mark("l1", "e1", CalendarMarks.Skipped, kind: CalendarMarks.Event), Mark("l1", "t1", CalendarMarks.LeftOut), Mark("l1", "t1", CalendarMarks.Retry, 5),
                Mark("l1", "t2", CalendarMarks.Attention, 6)],
            await Store.MarksAsync("l1", Token));
    }

    [Fact]
    public async Task Marks_never_outlive_their_link_and_go_when_it_starts_over()
    {
        Assert.False(await Store.SaveMarksAsync("gone", [Mark("gone", "t1", CalendarMarks.LeftOut)], [], Token));
        Assert.Empty(await Store.MarksAsync("gone", Token));

        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        await Store.SaveMarksAsync("l1", [Mark("l1", "t1", CalendarMarks.LeftOut)], [], Token);
        await Store.ClearItemsAsync("l1", Token);
        Assert.Empty(await Store.MarksAsync("l1", Token));
    }

    [Fact]
    public async Task A_runs_marks_are_written_only_while_its_use_holds()
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben") with { TagId = "tag2" }, Token);
        Assert.False(await Store.SaveRunAsync(Link("l1", "a1", "ben"), [Item("l1", "e1")], [], [Mark("l1", "t1", CalendarMarks.Attention)], [], Token));
        Assert.Empty(await Store.MarksAsync("l1", Token));

        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        Assert.True(await Store.SaveRunAsync(Link("l1", "a1", "ben"), [Item("l1", "e1")], [], [Mark("l1", "t1", CalendarMarks.Attention)], [], Token));
        Assert.Single(await Store.ItemsAsync("l1", Token));
        Assert.Single(await Store.MarksAsync("l1", Token));
    }

    [Fact]
    public async Task History_reads_newest_first_in_pages_for_its_person_and_only_for_links_that_are_there()
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        await Store.SaveLinkAsync(Link("l2", "a1", "ben", remote: "/cal/2/"), Token);
        await Store.SaveLinkAsync(Link("l3", "a2", "kim"), Token);
        await Store.AddHistoryAsync(
            [Entry("h1", "l1", "ben", 1), Entry("h2", "l2", "ben", 2), Entry("h3", "l1", "ben", 3), Entry("h4", "l3", "kim", 4), Entry("h5", "gone", "ben", 5),
                Entry("h6", "l3", "ben", 6)], Token);

        Assert.Equal(["h3", "h2", "h1"], (await Store.HistoryAsync("ben", null, null, 10, Token)).Select(each => each.Id));
        Assert.Equal(["h3", "h1"], (await Store.HistoryAsync("ben", "l1", null, 10, Token)).Select(each => each.Id));
        var first = await Store.HistoryAsync("ben", null, null, 2, Token);
        Assert.Equal(["h3", "h2"], first.Select(each => each.Id));
        Assert.Equal(["h1"], (await Store.HistoryAsync("ben", null, (first[^1].CreatedAt, first[^1].Id), 2, Token)).Select(each => each.Id));
        Assert.Equal(Entry("h1", "l1", "ben", 1), (await Store.HistoryAsync("ben", "l1", null, 10, Token))[^1]);
    }

    [Fact]
    public async Task History_older_than_the_cut_is_purged()
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        await Store.AddHistoryAsync([Entry("h1", "l1", "ben", 1), Entry("h2", "l1", "ben", 10)], Token);

        Assert.Equal(1, await Store.PurgeHistoryAsync(Monday.AddMinutes(5), Token));

        Assert.Equal(["h2"], (await Store.HistoryAsync("ben", null, null, 10, Token)).Select(each => each.Id));
    }

    [Fact]
    public async Task A_batch_reads_back_across_links_and_its_undo_is_taken_once_by_its_person_only()
    {
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        await Store.SaveLinkAsync(Link("l2", "a1", "ben", remote: "/cal/2/"), Token);
        await Store.SaveLinkAsync(Link("l3", "a2", "kim"), Token);
        await Store.AddHistoryAsync(
            [Entry("h1", "l1", "ben", 1, "b1") with { UndoJson = "{\"tasks\":[]}" }, Entry("h2", "l2", "ben", 1, "b1") with { UndoJson = "{\"tasks\":[]}" },
                Entry("h3", "l1", "ben", 2, "b2"), Entry("h4", "l3", "kim", 3, "b3") with { UndoJson = "{}" }], Token);

        Assert.Equal(["h1", "h2"], (await Store.HistoryBatchAsync("ben", "b1", Token)).Select(each => each.Id));
        Assert.Empty(await Store.HistoryBatchAsync("ben", "b3", Token));
        // Kim's batch isn't Ben's to take; a batch with no Undo has none to take.
        Assert.False(await Store.TakeUndoAsync("ben", "b3", Token));
        Assert.False(await Store.TakeUndoAsync("ben", "b2", Token));
        Assert.True(await Store.TakeUndoAsync("ben", "b1", Token));
        Assert.False(await Store.TakeUndoAsync("ben", "b1", Token));
        Assert.All(await Store.HistoryBatchAsync("ben", "b1", Token), entry => Assert.Null(entry.UndoJson));
        Assert.Equal("{}", (await Store.HistoryBatchAsync("kim", "b3", Token)).Single().UndoJson);
    }

    [Fact]
    public async Task A_new_use_leaves_the_pause_allow_once_and_run_state_alone_unless_it_starts_over()
    {
        // Dev 1 D2: a Settings change made while a run goes must not write back what it read.
        var link = Link("l1", "a1", "ben") with { SyncToken = "token-1", TaskCursor = 7, PausedAt = Monday, PauseReason = CalendarPause.DeleteGuard, AllowDeletes = true };
        await Store.SaveLinkAsync(link, Token);

        await Store.SetUseAsync(Link("l1", "a1", "ben", CalendarModes.Off) with { TagId = null, ItemsTagId = "tag1" }, restart: false, cancellation: Token);
        var kept = (await Store.LinkAsync("l1", Token))!;
        Assert.Equal((CalendarModes.Off, null, "tag1"), (kept.Mode, kept.TagId, kept.ItemsTagId));
        Assert.Equal(("token-1", 7L, true, (DateTimeOffset?)Monday), (kept.SyncToken, kept.TaskCursor, kept.AllowDeletes, kept.PausedAt));

        await Store.SaveMarksAsync("l1", [new CalendarMark("l1", CalendarMarks.Task, "old", CalendarMarks.LeftOut, null, null, Monday)], [], Token);
        // The review's choices go in with the restart that clears the old use's marks (Dev 1 1b E4).
        await Store.SetUseAsync(Link("l1", "a1", "ben") with { TagId = "tag2", Problem = null, Failures = 0 }, restart: true,
            [new CalendarMark("l1", CalendarMarks.Task, "t9", CalendarMarks.LeftOut, null, null, Monday)], Token);
        Assert.Equal(["t9"], (await Store.MarksAsync("l1", Token)).Select(each => each.SubjectId));
        var restarted = (await Store.LinkAsync("l1", Token))!;
        Assert.Equal(("tag2", (string?)null, 0L, false, (DateTimeOffset?)null), (restarted.TagId, restarted.SyncToken, restarted.TaskCursor, restarted.AllowDeletes, restarted.PausedAt));
    }

    public enum Ending { DeleteLink, DeleteAccount, RemoveUser, StartOver }

    [Theory]
    [InlineData(Ending.DeleteLink)]
    [InlineData(Ending.DeleteAccount)]
    [InlineData(Ending.RemoveUser)]
    [InlineData(Ending.StartOver)]
    public async Task Marks_and_history_go_with_their_link_or_person_and_nobody_elses(Ending ending)
    {
        await Store.SaveAccountAsync(Account("a1", "ben"), Token);
        await Store.SaveAccountAsync(Account("a2", "kim"), Token);
        await Store.SaveLinkAsync(Link("l1", "a1", "ben"), Token);
        await Store.SaveLinkAsync(Link("l2", "a2", "kim"), Token);
        foreach (var link in new[] { "l1", "l2" })
        {
            await Store.SaveMarksAsync(link, [Mark(link, "t1", CalendarMarks.LeftOut)], [], Token);
        }
        await Store.AddHistoryAsync([Entry("h1", "l1", "ben", 1), Entry("h2", "l2", "kim", 2)], Token);

        await (ending switch
        {
            Ending.DeleteLink => Store.DeleteLinkAsync("l1", Token),
            Ending.DeleteAccount => Store.DeleteAccountAsync("a1", Token),
            Ending.RemoveUser => Store.RemoveUserAsync("ben", Token),
            _ => Store.ForgetMarksAndHistoryAsync("ben", Token),
        });

        Assert.Empty(await Store.MarksAsync("l1", Token));
        Assert.Empty(await Store.HistoryAsync("ben", null, null, 10, Token));
        Assert.Single(await Store.MarksAsync("l2", Token));
        Assert.Single(await Store.HistoryAsync("kim", null, null, 10, Token));
        // Starting over keeps the connection and its links.
        Assert.Equal(ending == Ending.StartOver, await Store.LinkAsync("l1", Token) is not null);
    }
}

public sealed class SqliteCalendarStoreTests(SqliteFiles files) : CalendarStoreContract, IClassFixture<SqliteFiles>
{
    protected override async Task<ICalendarStore> CreateAsync() => new SqlCalendarStore(await files.NewDatabaseAsync());
}

public sealed class PostgresCalendarStoreTests(PostgresServer server) : CalendarStoreContract, IClassFixture<PostgresServer>
{
    protected override async Task<ICalendarStore> CreateAsync() => new SqlCalendarStore(await server.NewDatabaseAsync());
}
