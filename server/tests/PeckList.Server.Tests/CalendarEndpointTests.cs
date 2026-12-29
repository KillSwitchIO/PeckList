using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using PeckList.Calendars.Testing;
using PeckList.Core;
using PeckList.Core.Accounts;
using PeckList.Core.Calendars;
using PeckList.Server.Calendars;

namespace PeckList.Server.Tests;

/// <summary>Settings &gt; Calendars and shown events over HTTP (PL-134), against the fake calendar service.</summary>
public sealed partial class CalendarEndpointTests(ServerFixture fixture) : IClassFixture<ServerFixture>
{
    private readonly FakeCalendarProvider fake = new(push: false);
    private const string Password = "app-password";

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private WebApplicationFactory<Program> Server(bool on = true, bool withProvider = true, bool privateNetwork = false) =>
        fixture.Factory(("ADMIN_PASSWORD", "correct horse battery"), ("CALENDAR_SYNC", on ? "true" : "false"),
                ("CALENDAR_CALDAV_PRIVATE_NETWORK", privateNetwork ? "true" : "false"))
            .WithWebHostBuilder(host => host.ConfigureTestServices(services =>
            {
                if (withProvider) services.AddSingleton<ICalendarProvider>(fake);
            }));

    private static async Task<(HttpClient Client, string Id)> SignIn(WebApplicationFactory<Program> server, string username)
    {
        var accounts = server.Services.GetRequiredService<AccountService>();
        const string password = "a long enough password";
        var account = await accounts.CreateUserAsync(username, password, mustChangePassword: false, cancellation: Token);
        var client = server.CreateClient();
        (await client.PostAsJsonAsync("/auth/login", new { username, password }, Token)).EnsureSuccessStatusCode();
        return (client, account.Id);
    }

    private static JsonObject Entity(string id, string by, JsonObject fields)
    {
        const string stamp = "2026-11-24T10:00:00.000Z-0000-dev1";
        fields["id"] = id;
        fields["createdAt"] = "2026-11-24T10:00:00.000Z";
        fields["createdBy"] = by;
        fields["deletedAt"] ??= null;
        fields["origin"] = "dev1";
        var clocks = new JsonObject();
        foreach (var (field, _) in fields) if (field != "id") clocks[field] = stamp;
        fields["_hlc"] = clocks;
        return fields;
    }

    private static async Task PushAsync(HttpClient client, params (string Collection, JsonObject Entity)[] changes) =>
        (await client.PostAsJsonAsync("/api/sync", new
        {
            schemaVersion = WorkspaceSchema.CurrentVersion,
            cursor = (long?)null,
            changes = changes.Select(each => new { collection = each.Collection, entity = each.Entity }).ToArray(),
        }, Token)).EnsureSuccessStatusCode();

    /// <summary>An inbox and a tag of the person's, as their app would make them.</summary>
    private static Task WorkspaceAsync(HttpClient client, string userId, string prefix) => PushAsync(client,
        ("lists", Entity($"{prefix}INBOX", userId, new JsonObject { ["name"] = "Inbox", ["visibility"] = "private", ["isInbox"] = true, ["order"] = "a0" })),
        ("tags", Entity($"{prefix}TAG", userId, new JsonObject { ["name"] = "calendar", ["color"] = "#3366FF", ["order"] = "a0" })));

    private async Task<JsonObject> ConnectAsync(HttpClient client)
    {
        var connection = fake.AddAccount(username: $"sam{Guid.NewGuid():N}", password: Password);
        fake.AddCalendar(connection, "Personal");
        var answer = await client.PostAsJsonAsync("/api/calendars/accounts",
            new { provider = "fake", serverUrl = connection.ServerUrl, username = connection.Username, password = Password }, Token);
        Assert.Equal(HttpStatusCode.Created, answer.StatusCode);
        return (await answer.Content.ReadFromJsonAsync<JsonObject>(Token))!;
    }

    private static string LinkOf(JsonObject account) => (string)account["calendars"]![0]!["id"]!;

    /// <summary>The link as the list gives it.</summary>
    private static async Task<JsonObject> ListedAsync(HttpClient client, string linkId) =>
        (await client.GetFromJsonAsync<JsonObject>("/api/calendars", Token))!["accounts"]!.AsArray()
            .SelectMany(account => account!["calendars"]!.AsArray())
            .Single(link => (string)link!["id"]! == linkId)!.AsObject();

    /// <summary>The link once no run of it is queued or going, read as the app reads it while it shows "Syncing...".</summary>
    private static async Task<JsonObject> SettledAsync(HttpClient client, string linkId)
    {
        for (var tries = 0; tries < 400; tries++)
        {
            var link = await ListedAsync(client, linkId);
            if (!(bool)link["syncing"]!) return link;
            await Task.Delay(25, Token);
        }
        throw new TimeoutException($"calendar {linkId} still syncing");
    }

    /// <summary>Choose how a calendar is used and wait for the run that starts, as the app does.</summary>
    private static async Task<JsonObject> UseAsync(HttpClient client, string linkId, object request)
    {
        (await client.PutAsJsonAsync($"/api/calendars/{linkId}", request, Token)).EnsureSuccessStatusCode();
        return await SettledAsync(client, linkId);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task The_server_info_says_whether_calendar_sync_is_on(bool on)
    {
        await using var server = Server(on: on);

        var info = await server.CreateClient().GetFromJsonAsync<JsonObject>("/api/info", Token);

        Assert.Equal(on, (bool)info!["calendarSync"]!);
    }

    [Fact]
    public async Task Every_route_answers_404_while_calendar_sync_is_off()
    {
        await using var server = Server(on: false);
        var (client, _) = await SignIn(server, "ben");

        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/calendars", Token)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsJsonAsync("/api/calendars/accounts", new { serverUrl = "https://calendar.example.com" }, Token)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/calendars/events?from=2026-11-01&to=2026-11-30", Token)).StatusCode);
    }

    [Fact]
    public async Task A_calendar_kind_the_server_lacks_is_refused_and_the_rest_still_answers()
    {
        await using var server = Server(withProvider: false);
        var (client, _) = await SignIn(server, "ben");

        var answer = await client.PostAsJsonAsync("/api/calendars/accounts",
            new { provider = "exchange", serverUrl = "https://calendar.example.com/dav/", username = "sam", password = Password }, Token);
        var problem = await answer.Content.ReadFromJsonAsync<JsonObject>(Token);

        Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
        Assert.Equal("calendar_provider_unavailable", (string?)problem!["error"]);
        Assert.Empty((await client.GetFromJsonAsync<JsonObject>("/api/calendars", Token))!["accounts"]!.AsArray());
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/calendars/events?from=2026-11-01&to=2026-11-30", Token)).StatusCode);
        await server.Services.GetRequiredService<CalendarRuns>().RunDueAsync(new HashSet<string>(), Token);
    }

    [Fact]
    public void The_server_syncs_caldav_calendars_and_lists_their_overrides_with_the_series()
    {
        using var server = Server(withProvider: false);

        var caldav = server.Services.GetRequiredService<CalendarSync>().Provider("caldav");

        Assert.IsType<PeckList.CalDav.CalDavCalendarProvider>(caldav);
        Assert.Equal(new CalendarCapabilities(Push: false, CreateCalendar: true, SeriesListsOverrides: true), caldav.Capabilities);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_caldav_server_at_a_private_address_is_refused_unless_the_admin_allows_it(bool allowed)
    {
        await using var server = Server(withProvider: false, privateNetwork: allowed);
        var (client, userId) = await SignIn(server, "ben");

        // Nothing listens on port 1: allowed, the address is dialled and does not answer.
        var answer = await client.PostAsJsonAsync("/api/calendars/accounts",
            new { serverUrl = "http://127.0.0.1:1/dav/", username = "sam", password = Password }, Token);
        var problem = (await answer.Content.ReadFromJsonAsync<JsonObject>(Token))!;

        if (allowed)
        {
            Assert.NotEqual("calendar_address_blocked", (string?)problem["error"]);
        }
        else
        {
            Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
            Assert.Equal("calendar_address_blocked", (string?)problem["error"]);
        }
        Assert.Empty(await server.Services.GetRequiredService<ICalendarStore>().AccountsAsync(userId, Token));
    }

    [Fact]
    public async Task Connecting_checks_the_account_lists_its_calendars_and_never_gives_back_the_password()
    {
        await using var server = Server();
        var (client, userId) = await SignIn(server, "ben");

        var account = await ConnectAsync(client);
        var listing = await client.GetStringAsync("/api/calendars", Token);

        Assert.Equal("off", (string?)account["calendars"]![0]!["mode"]);
        Assert.Equal("Personal", (string?)account["calendars"]![0]!["name"]);
        Assert.DoesNotContain(Password, account.ToJsonString(), StringComparison.Ordinal);
        Assert.DoesNotContain(Password, listing, StringComparison.Ordinal);
        var stored = Assert.Single(await server.Services.GetRequiredService<ICalendarStore>().AccountsAsync(userId, Token));
        Assert.StartsWith(Core.Configuration.ConfigCipher.Prefix, stored.Secret, StringComparison.Ordinal);
        Assert.DoesNotContain(Password, stored.Secret, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_refused_password_is_answered_and_nothing_is_stored()
    {
        await using var server = Server();
        var (client, userId) = await SignIn(server, "ben");
        var connection = fake.AddAccount(username: "kim", password: Password);

        var answer = await client.PostAsJsonAsync("/api/calendars/accounts",
            new { provider = "fake", serverUrl = connection.ServerUrl, username = "kim", password = "wrong" }, Token);

        Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
        Assert.Equal("calendar_auth_failed", (string?)(await answer.Content.ReadFromJsonAsync<JsonObject>(Token))!["error"]);
        Assert.Empty(await server.Services.GetRequiredService<ICalendarStore>().AccountsAsync(userId, Token));
    }

    [Fact]
    public async Task Connecting_is_limited_per_person()
    {
        await using var server = Server();
        var (client, _) = await SignIn(server, "ben");
        var statuses = new List<HttpStatusCode>();

        for (var each = 0; each <= CalendarEndpoints.ConnectsPerWindow; each++)
        {
            statuses.Add((await client.PostAsJsonAsync("/api/calendars/accounts",
                new { provider = "fake", serverUrl = "https://calendar.example.com", username = "nobody", password = "wrong" }, Token)).StatusCode);
        }

        Assert.All(statuses.Take(CalendarEndpoints.ConnectsPerWindow), status => Assert.Equal(HttpStatusCode.BadRequest, status));
        Assert.Equal(HttpStatusCode.TooManyRequests, statuses[^1]);
    }

    [Fact]
    public async Task Sync_now_is_limited_per_person()
    {
        await using var server = Server();
        var (client, _) = await SignIn(server, "ben");
        var account = await ConnectAsync(client);
        await UseAsync(client, LinkOf(account), new { mode = "show" });
        var calls = fake.Calls;
        var statuses = new List<HttpStatusCode>();

        for (var each = 0; each < 20; each++) statuses.Add((await client.PostAsync($"/api/calendars/{LinkOf(account)}/sync", null, Token)).StatusCode);

        Assert.All(statuses.Take(CalendarEndpoints.SyncsPerWindow), status => Assert.Equal(HttpStatusCode.OK, status));
        Assert.All(statuses.Skip(CalendarEndpoints.SyncsPerWindow), status => Assert.Equal(HttpStatusCode.TooManyRequests, status));
        Assert.True(fake.Calls - calls <= CalendarEndpoints.SyncsPerWindow * 2, $"{fake.Calls - calls} calls to the calendar service");
    }

    [Fact]
    public async Task A_calendar_backing_off_is_not_run_by_hand_and_other_peoples_calendars_still_sync()
    {
        await using var server = Server();
        var (ben, _) = await SignIn(server, "ben");
        var (kim, _) = await SignIn(server, "kim");
        var account = await ConnectAsync(ben);
        var linkId = LinkOf(account);
        await UseAsync(ben, linkId, new { mode = "show" });
        var store = server.Services.GetRequiredService<ICalendarStore>();
        // As a run that timed out leaves it.
        var wait = DateTimeOffset.UtcNow.AddMinutes(10);
        await store.SaveLinkAsync((await store.LinkAsync(linkId, Token))! with { Problem = CalendarSync.TimedOut, Failures = 1, NextAttempt = wait }, Token);
        var calls = fake.Calls;

        var synced = (await (await ben.PostAsync($"/api/calendars/{linkId}/sync", null, Token)).Content.ReadFromJsonAsync<JsonObject>(Token))!;
        (await ben.PutAsJsonAsync($"/api/calendars/{linkId}", new { mode = "off" }, Token)).EnsureSuccessStatusCode();
        var flipped = (await (await ben.PutAsJsonAsync($"/api/calendars/{linkId}", new { mode = "show" }, Token)).Content.ReadFromJsonAsync<JsonObject>(Token))!;

        Assert.Equal(calls, fake.Calls);
        Assert.Equal(CalendarSync.TimedOut, (string?)synced["problem"]);
        Assert.NotNull(synced["nextAttempt"]);
        Assert.Equal(CalendarSync.TimedOut, (string?)flipped["problem"]);
        var link = (await store.LinkAsync(linkId, Token))!;
        Assert.Equal(1, link.Failures);
        Assert.Equal(wait.ToUnixTimeMilliseconds(), link.NextAttempt?.ToUnixTimeMilliseconds());

        var other = await ConnectAsync(kim);
        var shown = await UseAsync(kim, LinkOf(other), new { mode = "show" });
        Assert.True(shown["syncedAt"] is not null, $"not synced: {shown.ToJsonString()}");
    }

    [Fact]
    public async Task Choosing_a_use_answers_at_once_while_the_run_goes_on_on_the_server()
    {
        await using var server = Server();
        var (client, _) = await SignIn(server, "ben");
        var account = await ConnectAsync(client);
        var linkId = LinkOf(account);
        var calendarId = (await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(linkId, Token))!.RemoteId;
        // A calendar that takes longer than any request may: its listing never answers.
        fake.Hang(calendarId);
        var started = System.Diagnostics.Stopwatch.StartNew();

        var answer = await client.PutAsJsonAsync($"/api/calendars/{linkId}", new { mode = "show" }, Token);
        var pressed = await client.PostAsync($"/api/calendars/{linkId}/sync", null, Token);

        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        Assert.Equal(HttpStatusCode.OK, pressed.StatusCode);
        Assert.True(started.Elapsed < TimeSpan.FromSeconds(10), $"answered after {started.Elapsed}");
        Assert.True((bool)(await answer.Content.ReadFromJsonAsync<JsonObject>(Token))!["syncing"]!);
        var listed = await ListedAsync(client, linkId);
        Assert.True((bool)listed["syncing"]!);
        Assert.Null(listed["syncedAt"]);
    }

    [Fact]
    public async Task The_import_preview_counts_upcoming_events_for_the_owner_only_and_writes_nothing()
    {
        await using var server = Server();
        var (ben, _) = await SignIn(server, "ben");
        var (kim, _) = await SignIn(server, "kim");
        var account = await ConnectAsync(ben);
        var linkId = LinkOf(account);
        var calendarId = (await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(linkId, Token))!.RemoteId;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        CalendarTime Day(int from) => CalendarTime.Date(today.AddDays(from).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture));
        fake.Seed(calendarId, new EventData("Last week", "", Day(-7), Day(-6)));
        fake.Seed(calendarId, new EventData("Next week", "", Day(7), Day(8)));
        fake.Seed(calendarId, new EventData("Week after", "", Day(14), Day(15)));
        fake.Seed(calendarId, new EventData("Kim's party", "", Day(7), Day(8)), foreign: true);
        var etags = fake.Events(calendarId).Select(each => each.Etag).ToList();

        var preview = await ben.GetAsync($"/api/calendars/{linkId}/import-preview", Token);
        var theirs = await kim.GetAsync($"/api/calendars/{linkId}/import-preview", Token);

        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        Assert.Equal(2, (int)(await preview.Content.ReadFromJsonAsync<JsonObject>(Token))!["events"]!);
        Assert.Equal(HttpStatusCode.NotFound, theirs.StatusCode);
        Assert.Equal(etags, fake.Events(calendarId).Select(each => each.Etag));
        Assert.Equal("off", (string?)(await ListedAsync(ben, linkId))["mode"]);
    }

    [Fact]
    public async Task An_import_preview_that_breaks_answers_502_with_the_fixed_code_and_no_message()
    {
        await using var server = Server();
        var (ben, _) = await SignIn(server, "ben");
        var linkId = LinkOf(await ConnectAsync(ben));
        var calendarId = (await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(linkId, Token))!.RemoteId;
        fake.Hold(calendarId).SetException(new InvalidOperationException("SUMMARY:secret words from the calendar"));

        var preview = await ben.GetAsync($"/api/calendars/{linkId}/import-preview", Token);

        Assert.Equal(HttpStatusCode.BadGateway, preview.StatusCode);
        var body = await preview.Content.ReadAsStringAsync(Token);
        Assert.Contains(CalendarSync.Failed, body, StringComparison.Ordinal);
        Assert.DoesNotContain("secret words", body, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Changing_uses_over_and_over_queues_no_more_runs_than_Sync_now_allows()
    {
        await using var server = Server();
        var (client, _) = await SignIn(server, "ben");
        var connection = fake.AddAccount(username: $"sam{Guid.NewGuid():N}", password: Password);
        // Calendars that never answer, so every run asked for stays queued behind the first.
        var calendars = Enumerable.Range(1, CalendarEndpoints.SyncsPerWindow + 2).Select(each => fake.AddCalendar(connection, $"Calendar {each}")).ToList();
        foreach (var calendarId in calendars) fake.Hang(calendarId);
        var answer = await client.PostAsJsonAsync("/api/calendars/accounts",
            new { provider = "fake", serverUrl = connection.ServerUrl, username = connection.Username, password = Password }, Token);
        var links = (await answer.Content.ReadFromJsonAsync<JsonObject>(Token))!["calendars"]!.AsArray().Select(link => (string)link!["id"]!).ToList();

        var syncing = new List<bool>();
        foreach (var linkId in links)
        {
            var put = await client.PutAsJsonAsync($"/api/calendars/{linkId}", new { mode = "show" }, Token);
            Assert.Equal(HttpStatusCode.OK, put.StatusCode);
            syncing.Add((bool)(await put.Content.ReadFromJsonAsync<JsonObject>(Token))!["syncing"]!);
        }

        // The rest wait for the next due pass: they have never synced.
        Assert.Equal(CalendarEndpoints.SyncsPerWindow, syncing.Count(each => each));
        Assert.All(syncing.Skip(CalendarEndpoints.SyncsPerWindow), Assert.False);
        foreach (var linkId in links.Skip(CalendarEndpoints.SyncsPerWindow)) Assert.Null((await ListedAsync(client, linkId))["syncedAt"]);
    }

    [Fact]
    public async Task An_adapter_bug_is_logged_by_type_without_the_calendars_text()
    {
        await using var server = Server();
        var (client, _) = await SignIn(server, "ben");
        var account = await ConnectAsync(client);
        await UseAsync(client, LinkOf(account), new { mode = "show" });
        var lines = new LogLines();
        var services = server.Services;
        var runs = new CalendarRuns(services.GetRequiredService<CalendarSync>(), services.GetRequiredService<ICalendarStore>(),
            services.GetRequiredService<Core.Configuration.LiveSettings>(), services.GetRequiredService<CalendarNudges>(), services.GetRequiredService<CalendarChannels>(), TimeProvider.System, lines);
        fake.FailNext(new FormatException("SUMMARY:calendar text from the server"));

        var run = await runs.RunNowAsync(LinkOf(account), Token);

        Assert.Equal(CalendarSync.Failed, run.Problem);
        var line = Assert.Single(lines.All);
        Assert.Contains("System.FormatException", line, StringComparison.Ordinal);
        Assert.DoesNotContain("calendar text from the server", line, StringComparison.Ordinal);
        var link = (await services.GetRequiredService<ICalendarStore>().LinkAsync(LinkOf(account), Token))!;
        Assert.Equal(CalendarSync.Failed, link.Problem);
        Assert.NotNull(link.NextAttempt);
    }

    /// <summary>
    /// 2026-12-24 review: there is one lane for everyone's calendars, and nothing kept one person's
    /// links from holding it for a whole pass. A person's links get a share of a pass; the rest wait
    /// for the next one, where the link longest without a sync goes first.
    /// </summary>
    [Fact]
    public async Task One_persons_calendars_take_only_their_share_of_a_pass()
    {
        await using var server = Server();
        var (ben, _) = await SignIn(server, "ben");
        var (sam, _) = await SignIn(server, "sam");
        var first = LinkOf(await ConnectAsync(ben));
        var second = LinkOf(await ConnectAsync(ben));
        var sams = LinkOf(await ConnectAsync(sam));
        await UseAsync(ben, first, new { mode = "show" });
        await UseAsync(ben, second, new { mode = "show" });
        await UseAsync(sam, sams, new { mode = "show" });
        var services = server.Services;
        var store = services.GetRequiredService<ICalendarStore>();
        var runs = new CalendarRuns(services.GetRequiredService<CalendarSync>(), store,
            services.GetRequiredService<Core.Configuration.LiveSettings>(), services.GetRequiredService<CalendarNudges>(), services.GetRequiredService<CalendarChannels>(), TimeProvider.System,
            new LogLines())
        { PersonBudget = TimeSpan.FromTicks(1) };
        async Task<DateTimeOffset?> SyncedAsync(string link) => (await store.LinkAsync(link, Token))!.SyncedAt;
        var all = new HashSet<string> { first, second, sams };
        var before = (First: await SyncedAsync(first), Second: await SyncedAsync(second), Sams: await SyncedAsync(sams));

        await Task.Delay(20, Token);
        await runs.RunDueAsync(new HashSet<string>(), all, Token);

        Assert.NotEqual(before.First, await SyncedAsync(first));
        Assert.Equal(before.Second, await SyncedAsync(second));
        Assert.NotEqual(before.Sams, await SyncedAsync(sams));

        // The next pass starts with the one that waited.
        var after = await SyncedAsync(first);
        await Task.Delay(20, Token);
        await runs.RunDueAsync(new HashSet<string>(), all, Token);
        Assert.NotEqual(before.Second, await SyncedAsync(second));
        Assert.Equal(after, await SyncedAsync(first));
    }

    [Fact]
    public async Task A_calendar_problem_is_logged_with_the_services_answer_and_the_call()
    {
        await using var server = Server();
        var (client, _) = await SignIn(server, "ben");
        var account = await ConnectAsync(client);
        await UseAsync(client, LinkOf(account), new { mode = "show" });
        var lines = new LogLines();
        var services = server.Services;
        var runs = new CalendarRuns(services.GetRequiredService<CalendarSync>(), services.GetRequiredService<ICalendarStore>(),
            services.GetRequiredService<Core.Configuration.LiveSettings>(), services.GetRequiredService<CalendarNudges>(), services.GetRequiredService<CalendarChannels>(), TimeProvider.System, lines);
        fake.FailNext(new CalendarProblem(CalendarProblemKind.Refused, "calendar_refused", "Google answered 400 (badRequest)"));

        await runs.RunNowAsync(LinkOf(account), Token);

        var line = Assert.Single(lines.All);
        Assert.Contains("calendar_refused (Google answered 400 (badRequest)) in list", line, StringComparison.Ordinal);
    }

    /// <summary>Every line logged, with any exception attached, as text.</summary>
    private sealed class LogLines : Microsoft.Extensions.Logging.ILogger<CalendarRuns>
    {
        public List<string> All { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(Microsoft.Extensions.Logging.LogLevel logLevel) => true;

        public void Log<TState>(Microsoft.Extensions.Logging.LogLevel logLevel, Microsoft.Extensions.Logging.EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter) => All.Add(formatter(state, exception) + (exception is null ? "" : " " + exception));
    }

    [Fact]
    public async Task Someone_elses_calendars_are_out_of_reach()
    {
        await using var server = Server();
        var (ben, _) = await SignIn(server, "ben");
        var (kim, _) = await SignIn(server, "kim");
        var account = await ConnectAsync(ben);

        Assert.Empty((await kim.GetFromJsonAsync<JsonObject>("/api/calendars", Token))!["accounts"]!.AsArray());
        Assert.Equal(HttpStatusCode.NotFound, (await kim.PutAsJsonAsync($"/api/calendars/{LinkOf(account)}", new { mode = "show" }, Token)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await kim.PostAsync($"/api/calendars/{LinkOf(account)}/sync", null, Token)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await kim.DeleteAsync($"/api/calendars/accounts/{(string)account["id"]!}", Token)).StatusCode);
    }

    [Fact]
    public async Task Syncing_with_a_tag_sends_tagged_tasks_to_the_calendar()
    {
        await using var server = Server();
        var (client, userId) = await SignIn(server, "ben");
        await WorkspaceAsync(client, userId, "B");
        await PushAsync(client, ("tasks", Entity("BTASK1", userId, new JsonObject
        {
            ["title"] = "Dentist",
            ["notes"] = "",
            ["listId"] = "BINBOX",
            ["sectionId"] = null,
            ["parentId"] = null,
            ["order"] = "a0",
            ["status"] = "open",
            ["completedAt"] = null,
            ["completedBy"] = null,
            ["priority"] = 0,
            ["schedule"] = new JsonObject { ["start"] = "2026-11-30", ["end"] = null, ["allDay"] = true, ["timeZone"] = "Europe/London" },
            ["due"] = null,
            ["tags"] = new JsonObject { ["BTAG"] = new JsonObject { ["in"] = true, ["hlc"] = "2026-11-24T10:00:00.000Z-0000-dev1" } },
            ["assignees"] = new JsonObject(),
            ["blockedBy"] = new JsonObject(),
            ["recurrence"] = null,
            ["progress"] = 0,
        })));
        var account = await ConnectAsync(client);

        Assert.Equal("unknown_tag", (string?)(await (await client.PutAsJsonAsync($"/api/calendars/{LinkOf(account)}", new { mode = "sync", tagId = "NOPE" }, Token))
            .Content.ReadFromJsonAsync<JsonObject>(Token))!["error"]);
        var answer = await client.PutAsJsonAsync($"/api/calendars/{LinkOf(account)}", new { mode = "sync", tagId = "BTAG" }, Token);

        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        var link = (await answer.Content.ReadFromJsonAsync<JsonObject>(Token))!;
        Assert.Equal("sync", (string?)link["mode"]);
        var settled = await SettledAsync(client, LinkOf(account));
        Assert.NotNull(settled["syncedAt"]);
        var calendarId = (await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(LinkOf(account), Token))!.RemoteId;
        Assert.Equal("Dentist", Assert.Single(fake.Events(calendarId)).Data.Summary);
    }

    [Fact]
    public async Task Shown_events_list_by_occurrence_single_ones_edit_and_repeating_ones_only_hide()
    {
        await using var server = Server();
        var (client, userId) = await SignIn(server, "ben");
        await WorkspaceAsync(client, userId, "S");
        var account = await ConnectAsync(client);
        var calendarId = (await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(LinkOf(account), Token))!.RemoteId;
        fake.Seed(calendarId, new EventData("Dentist", "", CalendarTime.Local("2026-11-30T09:00", "Europe/London"), CalendarTime.Local("2026-11-30T09:30", "Europe/London")));
        fake.Seed(calendarId, new EventData("Gym", "", CalendarTime.Date("2026-11-02"), CalendarTime.Date("2026-11-03"), "FREQ=WEEKLY;BYDAY=MO"));
        await UseAsync(client, LinkOf(account), new { mode = "show" });

        var events = (await client.GetFromJsonAsync<JsonObject>("/api/calendars/events?from=2026-11-23&to=2026-12-06", Token))!["events"]!.AsArray();

        Assert.Equal(["2026-11-23 Gym", "2026-11-30 Gym", "2026-11-30 Dentist"], events.Select(each => $"{(string)each!["occurrence"]!} {(string)each["title"]!}"));
        var dentist = events.Single(each => (string)each!["title"]! == "Dentist")!;
        var gym = events.First(each => (string)each!["title"]! == "Gym")!;
        Assert.True((bool)dentist["editable"]!);
        Assert.False((bool)gym["editable"]!);

        var refused = await client.PatchAsJsonAsync($"/api/calendars/events/{(string)gym["id"]!}", new { title = "Swim" }, Token);
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("calendar_recurring_read_only", (string?)(await refused.Content.ReadFromJsonAsync<JsonObject>(Token))!["error"]);

        var edited = await client.PatchAsJsonAsync($"/api/calendars/events/{(string)dentist["id"]!}", new { title = "Dentist (moved)", start = "2026-12-01T10:00", end = "2026-12-01T10:45" }, Token);
        Assert.Equal(HttpStatusCode.OK, edited.StatusCode);
        Assert.Contains(fake.Events(calendarId), each => each.Data.Summary == "Dentist (moved)" && each.Data.Start == CalendarTime.Local("2026-12-01T10:00", "Europe/London"));

        (await client.PostAsJsonAsync($"/api/calendars/events/{(string)gym["id"]!}/hide", new { occurrence = "2026-11-23" }, Token)).EnsureSuccessStatusCode();
        var made = await client.PostAsJsonAsync($"/api/calendars/events/{(string)dentist["id"]!}/task", new { }, Token);
        Assert.Equal(HttpStatusCode.OK, made.StatusCode);
        Assert.NotNull((string?)(await made.Content.ReadFromJsonAsync<JsonObject>(Token))!["taskId"]);

        var after = (await client.GetFromJsonAsync<JsonObject>("/api/calendars/events?from=2026-11-23&to=2026-12-06", Token))!["events"]!.AsArray();
        Assert.Equal(["2026-11-30 Gym"], after.Select(each => $"{(string)each!["occurrence"]!} {(string)each["title"]!}"));
        Assert.Equal(2, fake.Events(calendarId).Count);
    }

    [Fact]
    public async Task A_range_longer_than_allowed_is_refused()
    {
        await using var server = Server();
        var (client, _) = await SignIn(server, "ben");

        var answer = await client.GetAsync("/api/calendars/events?from=2026-11-01&to=2027-01-15", Token);

        Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
    }

    [Fact]
    public async Task Disconnecting_removes_the_account_and_keeps_the_calendar()
    {
        await using var server = Server();
        var (client, _) = await SignIn(server, "ben");
        var account = await ConnectAsync(client);

        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/calendars/accounts/{(string)account["id"]!}", Token)).StatusCode);

        Assert.Empty((await client.GetFromJsonAsync<JsonObject>("/api/calendars", Token))!["accounts"]!.AsArray());
    }

    private static JsonObject TaskFields(string title, string? day, string tag, string list = "BINBOX") => new()
    {
        ["title"] = title,
        ["notes"] = "",
        ["listId"] = list,
        ["sectionId"] = null,
        ["parentId"] = null,
        ["order"] = "a0",
        ["status"] = "open",
        ["completedAt"] = null,
        ["completedBy"] = null,
        ["priority"] = 0,
        ["schedule"] = day is null ? null : new JsonObject { ["start"] = day, ["end"] = null, ["allDay"] = true, ["timeZone"] = "Europe/London" },
        ["due"] = null,
        ["tags"] = new JsonObject { [tag] = new JsonObject { ["in"] = true, ["hlc"] = "2026-11-24T10:00:00.000Z-0000-dev1" } },
        ["assignees"] = new JsonObject(),
        ["blockedBy"] = new JsonObject(),
        ["recurrence"] = null,
        ["progress"] = 0,
    };

    private static string Day(int from) => DateOnly.FromDateTime(DateTime.UtcNow).AddDays(from).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);

    private static async Task<JsonArray> RowsAsync(HttpClient client, string query = "") =>
        (await client.GetFromJsonAsync<JsonObject>($"/api/calendars/manager/items{query}", Token))!["items"]!.AsArray();

    /// <summary>A refusal's fixed code.</summary>
    private static async Task<string?> ErrorAsync(HttpResponseMessage response) =>
        (string?)(await response.Content.ReadFromJsonAsync<JsonObject>(Token))?["error"];

    /// <summary>The manager's history of one calendar.</summary>
    private static async Task<JsonArray> HistoryOfAsync(HttpClient client, string linkId) =>
        (await client.GetFromJsonAsync<JsonObject>($"/api/calendars/manager/history?link={linkId}", Token))!["entries"]!.AsArray();

    private static JsonNode Row(JsonArray rows, string title) => rows.Single(each => (string)each!["title"]! == title)!;

    /// <summary>Ben, his inbox and tag, a task "Dentist" tagged for next week, and a calendar synced with the tag.</summary>
    private async Task<(HttpClient Client, string UserId, string LinkId, string CalendarId)> SyncedAsync(WebApplicationFactory<Program> server, Action<string>? seed = null)
    {
        var (client, userId) = await SignIn(server, "ben");
        await WorkspaceAsync(client, userId, "B");
        await PushAsync(client, ("tasks", Entity("BTASK1", userId, TaskFields("Dentist", Day(7), "BTAG"))));
        var account = await ConnectAsync(client);
        var linkId = LinkOf(account);
        var calendarId = (await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(linkId, Token))!.RemoteId;
        seed?.Invoke(calendarId);
        await UseAsync(client, linkId, new { mode = "sync", tagId = "BTAG" });
        return (client, userId, linkId, calendarId);
    }

    [Fact]
    public async Task A_calendar_PeckList_made_is_deleted_with_its_events_and_forgotten_here_while_the_tasks_keep_their_tag()
    {
        await using var server = Server();
        var (client, userId) = await SignIn(server, "ben");
        await WorkspaceAsync(client, userId, "B");
        await PushAsync(client, ("tasks", Entity("BTASK1", userId, TaskFields("Dentist", Day(7), "BTAG"))));
        var account = await ConnectAsync(client);
        var made = await client.PostAsJsonAsync($"/api/calendars/accounts/{(string)account["id"]!}/calendars", new { name = "PeckList", tagId = "BTAG" }, Token);
        Assert.Equal(HttpStatusCode.Created, made.StatusCode);
        var link = (await made.Content.ReadFromJsonAsync<JsonObject>(Token))!;
        var linkId = (string)link["id"]!;
        Assert.True((bool)link["madeByPeckList"]!);
        await SettledAsync(client, linkId);
        var store = server.Services.GetRequiredService<ICalendarStore>();
        var calendarId = (await store.LinkAsync(linkId, Token))!.RemoteId;
        fake.Seed(calendarId, new EventData("Team lunch", "", CalendarTime.Date(Day(3)), CalendarTime.Date(Day(4))));
        Assert.NotEmpty(await HistoryOfAsync(client, linkId));

        var counted = (await client.GetFromJsonAsync<JsonObject>($"/api/calendars/{linkId}/delete", Token))!;
        Assert.Equal(2, (int)counted["events"]!);
        Assert.True(fake.HasCalendar(calendarId));

        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsync($"/api/calendars/{linkId}/delete", null, Token)).StatusCode);

        Assert.False(fake.HasCalendar(calendarId));
        Assert.Null(await store.LinkAsync(linkId, Token));
        Assert.Empty(await store.ItemsAsync(linkId, Token));
        Assert.Empty(await store.MarksAsync(linkId, Token));
        Assert.Empty(await HistoryOfAsync(client, linkId));
        var listed = (await client.GetFromJsonAsync<JsonObject>("/api/calendars", Token))!["accounts"]!.AsArray().SelectMany(each => each!["calendars"]!.AsArray());
        Assert.DoesNotContain(listed, each => (string)each!["id"]! == linkId);
        // The task stays, with its tag.
        var task = (await server.Services.GetRequiredService<Core.Storage.IEntityStore>().GetAsync("BTASK1", Token))!;
        Assert.True(task.Doc["tags"]!["BTAG"]!["in"]!.GetValue<bool>());
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsync($"/api/calendars/{linkId}/delete", null, Token)).StatusCode);
    }

    [Fact]
    public async Task Only_a_calendar_PeckList_made_can_be_deleted_and_only_by_its_owner()
    {
        await using var server = Server();
        var (client, _, linkId, calendarId) = await SyncedAsync(server);
        var (kim, _) = await SignIn(server, "kim");

        Assert.Equal("calendar_not_made", await ErrorAsync(await client.GetAsync($"/api/calendars/{linkId}/delete", Token)));
        Assert.Equal("calendar_not_made", await ErrorAsync(await client.PostAsync($"/api/calendars/{linkId}/delete", null, Token)));
        Assert.Equal(HttpStatusCode.NotFound, (await kim.PostAsync($"/api/calendars/{linkId}/delete", null, Token)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await kim.GetAsync($"/api/calendars/{linkId}/delete", Token)).StatusCode);
        Assert.True(fake.HasCalendar(calendarId));
        Assert.NotNull(await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(linkId, Token));
    }

    [Fact]
    public async Task A_calendar_deleted_outside_PeckList_stops_syncing_as_gone_and_can_be_removed()
    {
        await using var server = Server();
        var (client, _, linkId, calendarId) = await SyncedAsync(server);
        Assert.Equal("calendar_not_gone", await ErrorAsync(await client.PostAsync($"/api/calendars/{linkId}/remove", null, Token)));

        fake.DeleteCalendar(calendarId);
        (await client.PostAsync($"/api/calendars/{linkId}/sync", null, Token)).EnsureSuccessStatusCode();
        var link = await SettledAsync(client, linkId);

        Assert.Equal("calendar_gone", (string?)link["pauseReason"]);
        Assert.NotNull((string?)link["pausedAt"]);
        // Paused, so it isn't tried again every pass.
        Assert.Equal(0, (int?)(await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(linkId, Token))!.Failures);

        var (kim, _) = await SignIn(server, "kim");
        Assert.Equal(HttpStatusCode.NotFound, (await kim.PostAsync($"/api/calendars/{linkId}/remove", null, Token)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsync($"/api/calendars/{linkId}/remove", null, Token)).StatusCode);
        Assert.Null(await server.Services.GetRequiredService<ICalendarStore>().LinkAsync(linkId, Token));
    }

    [Fact]
    public async Task A_not_found_while_the_account_still_lists_the_calendar_is_a_failure_not_gone()
    {
        await using var server = Server();
        var (client, _, linkId, calendarId) = await SyncedAsync(server);

        fake.FailNext(new CalendarProblem(CalendarProblemKind.NotFound, "calendar_not_found", "an event is gone"));
        (await client.PostAsync($"/api/calendars/{linkId}/sync", null, Token)).EnsureSuccessStatusCode();
        var link = await SettledAsync(client, linkId);

        Assert.Null((string?)link["pauseReason"]);
        Assert.Equal("calendar_not_found", (string?)link["problem"]);
    }

    [Fact]
    public async Task The_manager_lists_synced_tasks_and_skipped_events_with_their_reasons_and_counts()
    {
        await using var server = Server();
        var (client, userId, linkId, _) = await SyncedAsync(server, calendarId =>
        {
            fake.Seed(calendarId, new EventData("Old party", "", CalendarTime.Date(Day(-7)), CalendarTime.Date(Day(-6))));
            fake.Seed(calendarId, new EventData("Kim's birthday", "", CalendarTime.Date(Day(9)), CalendarTime.Date(Day(10))), foreignReason: ForeignReasons.Birthday);
            fake.Seed(calendarId, new EventData("Team lunch", "", CalendarTime.Date(Day(3)), CalendarTime.Date(Day(4))));
        });
        // Paused, so the next task waits for a run that doesn't come.
        (await client.PostAsync($"/api/calendars/{linkId}/pause", null, Token)).EnsureSuccessStatusCode();
        await PushAsync(client, ("tasks", Entity("BTASK2", userId, TaskFields("Packing", Day(5), "BTAG"))));

        var page = (await client.GetFromJsonAsync<JsonObject>("/api/calendars/manager/items", Token))!;
        var rows = page["items"]!.AsArray();

        Assert.Equal(["Team lunch", "Packing", "Dentist"], rows.Where(each => (string)each!["section"]! == "synced").Select(each => (string)each!["title"]!));
        Assert.Equal(["Old party", "Kim's birthday"], rows.Where(each => (string)each!["section"]! == "calendar").Select(each => (string)each!["title"]!));
        Assert.Equal(("synced", "Personal", "BTAG", "BINBOX"), ((string)Row(rows, "Dentist")["state"]!, (string)Row(rows, "Dentist")["calendar"]!,
            (string)Row(rows, "Dentist")["tagId"]!, (string)Row(rows, "Dentist")["listId"]!));
        Assert.Equal("waiting", (string?)Row(rows, "Packing")["state"]);
        Assert.Equal(("skipped", "in_the_past"), ((string)Row(rows, "Old party")["state"]!, (string)Row(rows, "Old party")["reason"]!));
        Assert.Equal(("skipped", "birthday"), ((string)Row(rows, "Kim's birthday")["state"]!, (string)Row(rows, "Kim's birthday")["reason"]!));
        Assert.Equal(2, (int)page["counts"]!["synced"]!);
        Assert.Equal(1, (int)page["counts"]!["waiting"]!);
        Assert.Equal(2, (int)page["counts"]!["skipped"]!);

        Assert.Equal(["Packing"], (await RowsAsync(client, "?state=waiting")).Select(each => (string)each!["title"]!));
        Assert.Equal(["Dentist"], (await RowsAsync(client, "?q=dent")).Select(each => (string)each!["title"]!));
        Assert.Equal(2, (await RowsAsync(client, "?section=calendar")).Count);
        var first = (await client.GetFromJsonAsync<JsonObject>("/api/calendars/manager/items?limit=2", Token))!;
        Assert.Equal(2, first["items"]!.AsArray().Count);
        var rest = await RowsAsync(client, $"?limit=10&cursor={(string)first["next"]!}");
        Assert.Equal(3, rest.Count);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/calendars/manager/items?state=lost", Token)).StatusCode);

        // Skipping an invitation or a birthday keeps its own reason, so the page never offers an
        // Import the server refuses (Dev 1 R3).
        var birthday = (string)Row(rows, "Kim's birthday")["id"]!;
        (await client.PostAsJsonAsync("/api/calendars/manager/items/action", new { action = "skip", id = birthday }, Token)).EnsureSuccessStatusCode();
        Assert.Equal("birthday", (string?)Row(await RowsAsync(client), "Kim's birthday")["reason"]);
    }

    [Fact]
    public async Task Actions_on_one_row_mark_it_and_the_next_run_does_the_writing()
    {
        await using var server = Server();
        var (client, _, linkId, calendarId) = await SyncedAsync(server,
            calendarId => fake.Seed(calendarId, new EventData("Old party", "", CalendarTime.Date(Day(-7)), CalendarTime.Date(Day(-6)))));
        var rows = await RowsAsync(client);
        var dentist = (string)Row(rows, "Dentist")["id"]!;

        (await client.PostAsJsonAsync("/api/calendars/manager/items/action", new { action = "leave_out", id = dentist }, Token)).EnsureSuccessStatusCode();
        Assert.Equal("left_out", (string?)Row(await RowsAsync(client), "Dentist")["state"]);

        var party = (string)Row(rows, "Old party")["id"]!;
        (await client.PostAsJsonAsync("/api/calendars/manager/items/action", new { action = "import", id = party }, Token)).EnsureSuccessStatusCode();
        await SettledAsync(client, linkId);
        Assert.Equal("synced", (string?)Row(await RowsAsync(client), "Old party")["state"]);
        Assert.NotNull(fake.Events(calendarId).Single(each => each.Data.Summary == "Old party").Data.Marker);

        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/api/calendars/manager/items/action", new { action = "explode", id = dentist }, Token)).StatusCode);
        // Dentist is left out: Pair again would be dropped by the run, so the route says so (Dev 1).
        Assert.Equal(HttpStatusCode.Conflict,
            (await client.PostAsJsonAsync("/api/calendars/manager/items/action", new { action = "pair", id = dentist, eventId = party }, Token)).StatusCode);
        // A shared task's writer can store a short date: the date filter reads it as it is (Dev 1 D3).
        Assert.Equal("2026", CalendarManagerEndpoints.Day("2026"));
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/calendars/manager/items?from=2026-01-01&to=2099-12-31", Token)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsJsonAsync("/api/calendars/manager/items/action", new { action = "retry", id = "bm9wZQ" }, Token)).StatusCode);

        var (kim, kimId) = await SignIn(server, "kim");
        Assert.Equal(HttpStatusCode.NotFound, (await kim.PostAsJsonAsync("/api/calendars/manager/items/action", new { action = "include", id = dentist }, Token)).StatusCode);
        Assert.Empty(await RowsAsync(kim));
        // Ben's own calendar, naming a task of Kim's he can't see (Security N2).
        await PushAsync(kim, ("lists", Entity("KINBOX", kimId, new JsonObject { ["name"] = "Inbox", ["visibility"] = "private", ["isInbox"] = true, ["order"] = "a0" })),
            ("tasks", Entity("KTASK1", kimId, TaskFields("Kim's secret", Day(7), "KTAG", "KINBOX"))));
        var hers = CalendarManagerEndpoints.RowId(CalendarMarks.Task, linkId, "KTASK1");
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsJsonAsync("/api/calendars/manager/items/action", new { action = "leave_out", id = hers }, Token)).StatusCode);

        // Someone else's invitation, a birthday, and an item stored before the reasons: never imported (Security M1).
        var store = server.Services.GetRequiredService<ICalendarStore>();
        var invite = fake.Seed(calendarId, new EventData("Kim's party", "", CalendarTime.Date(Day(5)), CalendarTime.Date(Day(6))), foreign: true);
        var birthday = fake.Seed(calendarId, new EventData("Mum", "", CalendarTime.Date(Day(6)), CalendarTime.Date(Day(7))), foreignReason: ForeignReasons.Birthday);
        (await client.PostAsync($"/api/calendars/{linkId}/sync", null, Token)).EnsureSuccessStatusCode();
        await SettledAsync(client, linkId);
        var old = fake.Seed(calendarId, new EventData("Old invite", "", CalendarTime.Date(Day(8)), CalendarTime.Date(Day(9))), foreign: true);
        var oldJson = CalendarJson.Write(old with { ForeignReason = null }).Replace("\"foreignReason\":null", "\"foreign\":true", StringComparison.Ordinal);
        await store.SaveItemsAsync(linkId, [new CalendarItem(linkId, old.Id, null, old.Etag, oldJson, CalendarJson.Write(old.Data), null, DateTimeOffset.UtcNow)], [], Token);
        foreach (var eventId in new[] { invite.Id, birthday.Id, old.Id })
        {
            var refused = await client.PostAsJsonAsync("/api/calendars/manager/items/action",
                new { action = "import", id = CalendarManagerEndpoints.RowId(CalendarMarks.Event, linkId, eventId) }, Token);
            Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        }
        Assert.Equal("left_out", (string?)Row(await RowsAsync(client), "Dentist")["state"]);
    }

    [Fact]
    public async Task Pause_resume_and_allow_once_and_a_guard_pause_shows_on_the_link_in_settings()
    {
        await using var server = Server();
        var (client, _, linkId, _) = await SyncedAsync(server);

        var paused = (await (await client.PostAsync($"/api/calendars/{linkId}/pause", null, Token)).Content.ReadFromJsonAsync<JsonObject>(Token))!;
        Assert.Equal("person", (string?)paused["pauseReason"]);
        Assert.NotNull(paused["pausedAt"]);
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/calendars/{linkId}/allow-deletes", null, Token)).StatusCode);
        var resumed = (await (await client.PostAsync($"/api/calendars/{linkId}/resume", null, Token)).Content.ReadFromJsonAsync<JsonObject>(Token))!;
        Assert.Null(resumed["pausedAt"]);

        var store = server.Services.GetRequiredService<ICalendarStore>();
        await store.PauseLinkAsync((await store.LinkAsync(linkId, Token))!, CalendarPause.DeleteGuard,
            CalendarJson.ToJson(new CalendarGuard(38, 0, [], ["e1"])), DateTimeOffset.UtcNow, anyUse: true, Token);
        var listed = await ListedAsync(client, linkId);
        Assert.Equal(("delete_guard", 38, 0), ((string)listed["pauseReason"]!, (int)listed["guardEvents"]!, (int)listed["guardTasks"]!));

        (await client.PostAsync($"/api/calendars/{linkId}/allow-deletes", null, Token)).EnsureSuccessStatusCode();
        var allowed = await SettledAsync(client, linkId);
        Assert.Null(allowed["pausedAt"]);
        Assert.False((await store.LinkAsync(linkId, Token))!.AllowDeletes);

        var (kim, _) = await SignIn(server, "kim");
        Assert.Equal(HttpStatusCode.NotFound, (await kim.PostAsync($"/api/calendars/{linkId}/pause", null, Token)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await kim.PostAsync($"/api/calendars/{linkId}/resume", null, Token)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await kim.PostAsync($"/api/calendars/{linkId}/allow-deletes", null, Token)).StatusCode);
    }

    [Fact]
    public async Task Off_and_sync_again_with_the_same_tag_keeps_the_items_and_another_tag_starts_over()
    {
        await using var server = Server();
        var (client, userId, linkId, calendarId) = await SyncedAsync(server);
        var store = server.Services.GetRequiredService<ICalendarStore>();
        var made = Assert.Single(fake.Events(calendarId));

        var off = await UseAsync(client, linkId, new { mode = "off" });
        Assert.Equal("BTAG", (string?)off["keptTagId"]);
        Assert.Single(await store.ItemsAsync(linkId, Token));

        // Deleted on the calendar while off: on again, the task goes to Trash as for any calendar delete.
        fake.Remove(calendarId, made.Id);
        await UseAsync(client, linkId, new { mode = "sync", tagId = "BTAG" });
        var task = (await server.Services.GetRequiredService<Core.Storage.IEntityStore>().GetAsync("BTASK1", Token))!.Doc;
        Assert.NotNull(task["deletedAt"]);
        Assert.Empty(fake.Events(calendarId));

        await PushAsync(client, ("tags", Entity("BTAG2", userId, new JsonObject { ["name"] = "work", ["color"] = "#33AA66", ["order"] = "a1" })));
        await UseAsync(client, linkId, new { mode = "off" });
        var other = await UseAsync(client, linkId, new { mode = "sync", tagId = "BTAG2" });
        Assert.Null(other["keptTagId"]);
        Assert.Null((await store.LinkAsync(linkId, Token))!.ItemsTagId);
    }

    [Fact]
    public async Task The_history_lists_a_persons_runs_with_their_titles_and_nobody_elses()
    {
        await using var server = Server();
        var (client, _, linkId, _) = await SyncedAsync(server);

        var history = (await client.GetFromJsonAsync<JsonObject>("/api/calendars/manager/history", Token))!["entries"]!.AsArray();
        var entry = Assert.Single(history)!;
        Assert.Equal(("run", "Personal", 1), ((string)entry["kind"]!, (string)entry["calendar"]!, (int)entry["summary"]!["eventsCreated"]!));
        Assert.Equal("Dentist", (string?)entry["summary"]!["titles"]![0]);
        Assert.Single((await client.GetFromJsonAsync<JsonObject>($"/api/calendars/{linkId}/history", Token))!["entries"]!.AsArray());

        var (kim, _) = await SignIn(server, "kim");
        Assert.Empty((await kim.GetFromJsonAsync<JsonObject>("/api/calendars/manager/history", Token))!["entries"]!.AsArray());
        Assert.Equal(HttpStatusCode.NotFound, (await kim.GetAsync($"/api/calendars/{linkId}/history", Token)).StatusCode);
    }
}
