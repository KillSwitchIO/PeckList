using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using PeckList.Core.Accounts;
using PeckList.Core.Telemetry;

namespace PeckList.Server.Tests;

/// <summary>Crash reports (PL-116): only when the person says so, scrubbed, through the server, kept when the collector is away.</summary>
public sealed class CrashReportTests(ServerFixture fixture) : IClassFixture<ServerFixture>
{
    private const string AdminPassword = "correct horse battery";
    private const string Password = "a long enough password";

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private sealed class FakeCollector : ICrashSender
    {
        public List<(Uri Url, CrashReport Report)> Sent { get; } = [];
        public bool Down { get; set; }

        /// <summary>Reports of this kind are turned down for good, as the collector does one it cannot read.</summary>
        public string? Refuses { get; set; }

        public Task SendAsync(Uri url, CrashReport report, CancellationToken cancellation)
        {
            if (Down) throw new HttpRequestException("connection refused");
            if (report.Kind == Refuses) throw new HttpRequestException("400", null, HttpStatusCode.BadRequest);
            Sent.Add((url, report));
            return Task.CompletedTask;
        }
    }

    private (WebApplicationFactory<Program> Server, FakeCollector Collector) Start(params (string, string)[] settings)
    {
        var collector = new FakeCollector();
        var server = fixture.Factory([("ADMIN_PASSWORD", AdminPassword), ("DB_PATH", fixture.NewDbPath()), ("TELEMETRY", "on"), .. settings])
            .WithWebHostBuilder(host => host.ConfigureTestServices(services => services.AddSingleton<ICrashSender>(collector)));
        return (server, collector);
    }

    private static async Task<HttpClient> LogIn(WebApplicationFactory<Program> server, string username, string password)
    {
        var client = server.CreateClient();
        (await client.PostAsJsonAsync("/auth/login", new { username, password }, Token)).EnsureSuccessStatusCode();
        return client;
    }

    private static async Task<HttpClient> NewUser(WebApplicationFactory<Program> server, string username)
    {
        await server.Services.GetRequiredService<AccountService>().CreateUserAsync(username, Password, mustChangePassword: false, cancellation: Token);
        return await LogIn(server, username, Password);
    }

    private static object Crash() => new
    {
        source = "web",
        version = "0.8.0",
        kind = "TypeError",
        fingerprint = "a1b2c3d4",
        stack = "TypeError: cannot read title of undefined (sam@example.com)\n    at render (https://tasks.zebra-example.test/assets/index-abc.js?v=2:10:5)",
        device = new[] { "browser:firefox", "os:linux", "my-secret:thing" },
    };

    // The general limit (28 MB) let anyone signed in have the server read that much for a report
    // that is cut to a few KB anyway (2026-12-24 review).
    [Fact]
    public void An_apps_reports_are_read_only_up_to_a_small_size()
    {
        var (server, _) = Start();
        using var owned = server;
        _ = server.CreateClient();
        var endpoints = server.Services.GetRequiredService<Microsoft.AspNetCore.Routing.EndpointDataSource>().Endpoints
            .OfType<Microsoft.AspNetCore.Routing.RouteEndpoint>()
            .Where(endpoint => endpoint.RoutePattern.RawText is "/api/crash-reports" or "/api/telemetry"
                && endpoint.Metadata.GetMetadata<Microsoft.AspNetCore.Routing.HttpMethodMetadata>()?.HttpMethods.Contains("POST") == true)
            .ToList();
        Assert.Equal(2, endpoints.Count);
        Assert.All(endpoints, endpoint => Assert.Equal(64 * 1024,
            endpoint.Metadata.GetMetadata<Microsoft.AspNetCore.Http.Metadata.IRequestSizeLimitMetadata>()?.MaxRequestBodySize));
    }

    [Fact]
    public async Task An_apps_report_goes_through_the_server_with_no_address_email_or_unknown_device_kind()
    {
        var (server, collector) = Start(("TELEMETRY_URL", "https://collector.example/api/public/v1/ping"));
        using var owned = server;
        var sam = await NewUser(server, "sam");
        Assert.True((await sam.GetFromJsonAsync<TelemetryStatus>("/api/telemetry", Token))!.CrashReportsEnabled);
        Assert.Equal(HttpStatusCode.NoContent, (await sam.PostAsJsonAsync("/api/crash-reports", Crash(), Token)).StatusCode);

        var (url, report) = Assert.Single(collector.Sent);
        Assert.Equal("https://collector.example/api/public/v1/crash", url.ToString());
        Assert.Equal(("web", "0.8.0", "release", "TypeError", "a1b2c3d4"), (report.Source, report.Version, report.Channel, report.Kind, report.Fingerprint));
        Assert.True(Guid.TryParse(report.InstallId, out _));
        Assert.Equal(["browser:firefox", "os:linux"], report.Device);
        var text = JsonSerializer.Serialize(report);
        Assert.DoesNotContain("zebra", text);
        Assert.DoesNotContain("sam@example.com", text);
        Assert.Contains("/assets/index-abc.js:10:5", report.Stack);
        Assert.Null(CrashReports.Problem(report));
    }

    [Fact]
    public async Task Never_sends_nothing_and_turns_usage_sharing_off_and_crash_reports_off_offers_none()
    {
        var (server, collector) = Start();
        using (server)
        {
            var sam = await NewUser(server, "sam");
            var chosen = await (await sam.PutAsJsonAsync("/api/telemetry/choice", new { crashReports = "never" }, Token))
                .Content.ReadFromJsonAsync<TelemetryStatus>(Token);
            Assert.Equal(("never", false), (chosen!.CrashReports, chosen.ShareUsage));
            Assert.Equal(HttpStatusCode.NoContent, (await sam.PostAsJsonAsync("/api/crash-reports", Crash(), Token)).StatusCode);
            Assert.Empty(collector.Sent);
        }
        var (off, _) = Start(("CRASH_REPORTS", "false"));
        using (off)
        {
            var kim = await NewUser(off, "kim");
            Assert.False((await kim.GetFromJsonAsync<TelemetryStatus>("/api/telemetry", Token))!.CrashReportsEnabled);
            Assert.Equal(HttpStatusCode.NotFound, (await kim.PostAsJsonAsync("/api/crash-reports", Crash(), Token)).StatusCode);
        }
    }

    [Fact]
    public async Task A_report_waits_while_the_collector_is_away_and_goes_at_the_next_look()
    {
        var (server, collector) = Start();
        using var owned = server;
        var sam = await NewUser(server, "sam");
        collector.Down = true;
        Assert.Equal(HttpStatusCode.NoContent, (await sam.PostAsJsonAsync("/api/crash-reports", Crash(), Token)).StatusCode);
        Assert.Empty(collector.Sent);
        collector.Down = false;
        var service = server.Services.GetServices<Microsoft.Extensions.Hosting.IHostedService>().OfType<TelemetryService>().Single();
        await service.RunOnceAsync(Token);
        Assert.Single(collector.Sent);
        await service.RunOnceAsync(Token);
        Assert.Single(collector.Sent);
    }

    // One report the collector turns down used to stay first in line for good: nothing behind it
    // went, and neither did the usage report, which the same hourly look sends (2026-12-24 review).
    [Fact]
    public async Task A_report_the_collector_turns_down_is_dropped_and_the_rest_still_go()
    {
        var (server, collector) = Start();
        using var owned = server;
        var crashes = server.Services.GetRequiredService<CrashReporting>();
        collector.Down = true;
        foreach (var kind in new[] { "TypeError", "RangeError", "SyntaxError" })
        {
            await crashes.SendOrQueueAsync(crashes.FromApp(new AppCrash("web", "0.8.0", kind, "a1b2c3d4", "at x", [])), Token);
        }
        collector.Down = false;
        collector.Refuses = "TypeError";
        await crashes.RetryAsync(Token);
        Assert.Equal(2, collector.Sent.Count);
        collector.Refuses = null;
        await crashes.RetryAsync(Token);
        Assert.Equal(2, collector.Sent.Count);
        // And the collector being away mid-way is no error: what is left waits.
        collector.Down = true;
        await crashes.SendOrQueueAsync(crashes.FromApp(new AppCrash("web", "0.8.0", "TypeError", "a1b2c3d4", "at x", [])), Token);
        await crashes.RetryAsync(Token);
        collector.Down = false;
        await crashes.RetryAsync(Token);
        Assert.Equal(3, collector.Sent.Count);
    }

    // The whole text went through four pattern passes before it was cut to 8 KB.
    [Fact]
    public void A_huge_stack_is_cut_before_it_is_cleaned()
    {
        var huge = string.Concat(Enumerable.Repeat("at render (https://tasks.example.test/assets/index.js?v=2:10:5) sam@example.com\n", 200_000));
        var watch = System.Diagnostics.Stopwatch.StartNew();
        var clean = CrashReports.Clean(new CrashReport { Source = "web", Version = "0.8.0", Channel = "release", Kind = "TypeError", Fingerprint = "a1b2c3d4", Stack = huge, Logs = [huge], Device = [] });
        Assert.True(watch.Elapsed < TimeSpan.FromMilliseconds(500), $"took {watch.Elapsed}");
        Assert.True(clean.Stack.Length <= CrashReport.MaxStack);
        Assert.DoesNotContain("example.test", clean.Stack);
        Assert.DoesNotContain("sam@", clean.Stack);
        Assert.DoesNotContain("sam@", clean.Logs.Single());
    }

    [Fact]
    public async Task The_servers_own_crashes_are_kept_for_the_admin_who_sends_or_forgets_each()
    {
        var (server, collector) = Start();
        using var owned = server;
        var crashes = server.Services.GetRequiredService<CrashReporting>();
        for (var index = 0; index < 2; index++)
        {
            try
            {
                throw new InvalidOperationException("broke while reading https://tasks.zebra-example.test/?token=abc");
            }
            catch (InvalidOperationException error)
            {
                await crashes.RecordServerCrashAsync(error, Token);
            }
        }
        var admin = await LogIn(server, "admin", AdminPassword);
        var listed = await admin.GetFromJsonAsync<JsonObject>("/api/admin/crash-reports", Token);
        var crash = Assert.Single(listed!["crashes"]!.AsArray())!;
        Assert.Equal(2, (int)crash["count"]!);
        Assert.Equal("InvalidOperationException", (string?)crash["report"]!["kind"]);
        Assert.DoesNotContain("zebra", crash.ToJsonString());
        Assert.DoesNotContain("token=abc", crash.ToJsonString());

        var print = (string)crash["fingerprint"]!;
        Assert.Equal(HttpStatusCode.NoContent, (await admin.PostAsync($"/api/admin/crash-reports/{print}/send", null, Token)).StatusCode);
        Assert.Equal("server", Assert.Single(collector.Sent).Report.Source);
        Assert.Empty((await admin.GetFromJsonAsync<JsonObject>("/api/admin/crash-reports", Token))!["crashes"]!.AsArray());
    }
}
