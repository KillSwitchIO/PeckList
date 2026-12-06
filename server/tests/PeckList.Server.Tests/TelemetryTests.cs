using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using PeckList.Core.Telemetry;

namespace PeckList.Server.Tests;

/// <summary>The daily usage report (PL-116): buckets only, once a day, off when asked.</summary>
public sealed class TelemetryTests(ServerFixture fixture) : IClassFixture<ServerFixture>
{
    private const string AdminPassword = "correct horse battery";

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private sealed class FakeSender : ITelemetrySender
    {
        public List<(Uri Url, TelemetryPing Ping)> Sent { get; } = [];

        public Task SendAsync(Uri url, TelemetryPing ping, CancellationToken cancellation)
        {
            Sent.Add((url, ping));
            return Task.CompletedTask;
        }
    }

    private (WebApplicationFactory<Program> Server, FakeSender Sender) Start(params (string, string)[] settings)
    {
        var sender = new FakeSender();
        var server = fixture.Factory([("ADMIN_PASSWORD", AdminPassword), ("DB_PATH", fixture.NewDbPath()), ("TELEMETRY", "on"), .. settings])
            .WithWebHostBuilder(host => host.ConfigureTestServices(services => services.AddSingleton<ITelemetrySender>(sender)));
        return (server, sender);
    }

    /// <summary>A server with TELEMETRY not set at all, as a checkout's or CI's build starts it.</summary>
    private (WebApplicationFactory<Program> Server, FakeSender Sender) StartWithTelemetryUnset()
    {
        var sender = new FakeSender();
        var server = fixture.Factory([("ADMIN_PASSWORD", AdminPassword), ("DB_PATH", fixture.NewDbPath()), ("TELEMETRY", "")])
            .WithWebHostBuilder(host => host.ConfigureTestServices(services => services.AddSingleton<ITelemetrySender>(sender)));
        return (server, sender);
    }

    private static async Task<HttpClient> LogIn(WebApplicationFactory<Program> server)
    {
        var client = server.Browser();
        (await client.PostAsJsonAsync("/auth/login", new { username = "admin", password = AdminPassword }, Token)).EnsureSuccessStatusCode();
        return client;
    }

    private static TelemetryService Service(WebApplicationFactory<Program> server) =>
        server.Services.GetServices<Microsoft.Extensions.Hosting.IHostedService>().OfType<TelemetryService>().Single();

    /// <summary>Makes the install this many hours old (its id made then).</summary>
    private static async Task AgeInstall(WebApplicationFactory<Program> server, double hours)
    {
        await server.Services.GetRequiredService<TelemetryReport>().InstallAsync(Token);
        await server.Services.GetRequiredService<Core.Accounts.ISecretStore>().PutAsync(
            TelemetryReport.Kind, "installed-at",
            DateTimeOffset.UtcNow.AddHours(-hours).ToString("O", System.Globalization.CultureInfo.InvariantCulture), Token);
    }

    [Fact]
    public void A_test_server_never_reaches_the_projects_collector()
    {
        // A test that turns reports on without its own fake once sent real ones, counted as installs.
        using var server = fixture.Factory(("ADMIN_PASSWORD", AdminPassword), ("TELEMETRY", "on"), ("CRASH_REPORTS", "true"));
        Assert.IsNotType<HttpTelemetrySender>(server.Services.GetRequiredService<ITelemetrySender>());
        Assert.IsNotType<HttpCrashSender>(server.Services.GetRequiredService<ICrashSender>());
    }

    [Fact]
    public async Task The_report_holds_buckets_and_switches_and_nothing_that_names_anyone()
    {
        var (server, _) = Start(("PUBLIC_URL", "https://tasks.zebra-example.test"));
        using var _server = server;
        var admin = await LogIn(server);
        Assert.Equal(HttpStatusCode.Created, (await admin.PostAsJsonAsync("/api/admin/users", new { username = "zebrafinch" }, Token)).StatusCode);

        var response = await admin.GetAsync("/api/admin/telemetry", Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var text = await response.Content.ReadAsStringAsync(Token);
        Assert.DoesNotContain("zebra", text, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("admin\"", text);

        var info = JsonSerializer.Deserialize<TelemetryInfo>(text, JsonSerializerOptions.Web)!;
        Assert.True(info.Enabled);
        Assert.Equal(ServerSettingsDefaults.Url, info.Url);
        Assert.Null(TelemetryBuckets.Problem(info.Report));
        Assert.Equal("2-5", info.Report.Scale.Users);
        Assert.Equal("sqlite", info.Report.Runtime.Database);
        Assert.True(info.Report.Setup.LocalLogin);
        // Schema 3: the machine, sizes, rows and more of the setup, all buckets or names off a list.
        Assert.Equal(TelemetryPing.CurrentSchema, info.Report.Schema);
        Assert.Equal(("off", true, true, false), (info.Report.Setup.Email, info.Report.Setup.Passkeys, info.Report.Setup.HttpsAddress, info.Report.Setup.BehindProxy));
        Assert.NotNull(info.Report.Host);
        Assert.NotEqual("unknown", info.Report.Host.TimeZone);
        Assert.NotNull(info.Report.Storage);
        Assert.Equal("2-5", info.Report.Rows!["accounts"]);
        Assert.True(info.Report.Rows.Keys.All(TelemetryRows.Names.Contains));

        // The same install id until an admin asks for a new one.
        var again = (await admin.GetFromJsonAsync<TelemetryInfo>("/api/admin/telemetry", Token))!;
        Assert.Equal(info.Report.InstallId, again.Report.InstallId);
        Assert.Equal(HttpStatusCode.NoContent, (await admin.PostAsync("/api/admin/telemetry/new-id", null, Token)).StatusCode);
        var renewed = (await admin.GetFromJsonAsync<TelemetryInfo>("/api/admin/telemetry", Token))!;
        Assert.NotEqual(info.Report.InstallId, renewed.Report.InstallId);
    }

    [Fact]
    public async Task A_report_goes_once_a_day_however_often_the_service_looks()
    {
        var (server, sender) = Start(("TELEMETRY_URL", "https://collector.example.test/v1/ping"));
        using var _server = server;
        var service = Service(server);
        await AgeInstall(server, 30);

        await service.RunOnceAsync(Token);
        await service.RunOnceAsync(Token);
        var sent = Assert.Single(sender.Sent);
        Assert.Equal("https://collector.example.test/v1/ping", sent.Url.ToString());

        // A day later the next one goes.
        await server.Services.GetRequiredService<TelemetryReport>().MarkSentAsync(DateTimeOffset.UtcNow.AddHours(-25), Token);
        await service.RunOnceAsync(Token);
        Assert.Equal(2, sender.Sent.Count);
    }

    // 0.18.0-rc.3: test containers, CI and QA servers live minutes or hours, and every one sent a
    // report the first hour, so the telemetry dashboard showed hundreds of installs that were tests.
    [Fact]
    public async Task The_first_report_waits_until_the_install_is_a_day_old()
    {
        var (server, sender) = Start();
        using var _server = server;
        var service = Service(server);

        await service.RunOnceAsync(Token);
        Assert.Empty(sender.Sent);
        await AgeInstall(server, 23);
        await service.RunOnceAsync(Token);
        Assert.Empty(sender.Sent);

        await AgeInstall(server, 25);
        await service.RunOnceAsync(Token);
        var sent = Assert.Single(sender.Sent);
        Assert.Equal(1, sent.Ping.InstallAgeDays);
    }

    [Fact]
    public void A_build_from_a_checkout_or_CI_sends_no_report_unless_TELEMETRY_is_set()
    {
        // The test run's own build is unstamped, as a developer's or CI's is: the dev channel.
        Assert.Equal("dev", ServerApp.Channel);
        Assert.False(ServerApp.TelemetryByDefault);
        var path = fixture.NewDbPath();
        string? Bare(string key) => key == "DB_PATH" ? path : null;
        Assert.False(SettingsLoader.Load(new Core.Configuration.FileAwareSecretSource(Bare), inContainer: false).Settings.Telemetry);
        string? AskedFor(string key) => key == "TELEMETRY" ? "true" : Bare(key);
        Assert.True(SettingsLoader.Load(new Core.Configuration.FileAwareSecretSource(AskedFor), inContainer: false).Settings.Telemetry);
    }

    // The server as it runs, not the settings parser alone: a build from a checkout sends nothing
    // a day old or not, an unrelated save on the settings page keeps it that way, and only
    // TELEMETRY=true (here, from the page) turns it on.
    [Fact]
    public async Task A_running_server_of_a_checkout_build_sends_nothing_until_TELEMETRY_is_turned_on()
    {
        var (server, sender) = StartWithTelemetryUnset();
        using var _server = server;
        var service = Service(server);
        await AgeInstall(server, 30);
        var admin = await LogIn(server);

        await service.RunOnceAsync(Token);
        Assert.Empty(sender.Sent);
        Assert.False((await admin.GetFromJsonAsync<TelemetryInfo>("/api/admin/telemetry", Token))!.Enabled);

        // Saving a setting that has nothing to do with it must not bring the report back.
        (await admin.PutAsJsonAsync("/api/admin/settings", new { values = new Dictionary<string, string> { ["REGISTRATION"] = "open" } }, Token)).EnsureSuccessStatusCode();
        Assert.False((await admin.GetFromJsonAsync<TelemetryInfo>("/api/admin/telemetry", Token))!.Enabled);
        await service.RunOnceAsync(Token);
        Assert.Empty(sender.Sent);

        (await admin.PutAsJsonAsync("/api/admin/settings", new { values = new Dictionary<string, string> { ["TELEMETRY"] = "true" } }, Token)).EnsureSuccessStatusCode();
        Assert.True((await admin.GetFromJsonAsync<TelemetryInfo>("/api/admin/telemetry", Token))!.Enabled);
        await service.RunOnceAsync(Token);
        Assert.Single(sender.Sent);
    }

    // The privacy page says an admin's new install id makes the first report wait a day again.
    [Fact]
    public async Task A_new_install_id_makes_the_first_report_wait_a_day_again()
    {
        var (server, sender) = Start();
        using var _server = server;
        var service = Service(server);
        await AgeInstall(server, 30);
        var admin = await LogIn(server);
        var before = (await admin.GetFromJsonAsync<TelemetryInfo>("/api/admin/telemetry", Token))!.Report.InstallId;

        Assert.Equal(HttpStatusCode.NoContent, (await admin.PostAsync("/api/admin/telemetry/new-id", null, Token)).StatusCode);
        await service.RunOnceAsync(Token);
        Assert.Empty(sender.Sent);

        await AgeInstall(server, 25);
        await service.RunOnceAsync(Token);
        var sent = Assert.Single(sender.Sent);
        Assert.NotEqual(before, sent.Ping.InstallId);
    }

    [Fact]
    public async Task The_settings_page_shows_the_report_off_by_default_in_a_build_from_a_checkout()
    {
        var (server, _) = Start();
        using var _server = server;
        var admin = await LogIn(server);
        var view = await admin.GetFromJsonAsync<SettingsView>("/api/admin/settings", Token);
        Assert.Equal("false", view!.Settings.Single(setting => setting.Key == "TELEMETRY").Default);
    }

    [Theory]
    [InlineData("TELEMETRY", "off")]
    [InlineData("DO_NOT_TRACK", "1")]
    public async Task Turned_off_nothing_goes(string key, string value)
    {
        var (server, sender) = Start((key, value));
        using var _server = server;
        await Service(server).RunOnceAsync(Token);
        Assert.Empty(sender.Sent);
        var admin = await LogIn(server);
        Assert.False((await admin.GetFromJsonAsync<TelemetryInfo>("/api/admin/telemetry", Token))!.Enabled);
    }

    [Fact]
    public async Task Only_admins_who_manage_settings_see_or_change_it()
    {
        var (server, _) = Start();
        using var _server = server;
        Assert.Equal(HttpStatusCode.Unauthorized, (await server.CreateClient().GetAsync("/api/admin/telemetry", Token)).StatusCode);
    }

    private static class ServerSettingsDefaults
    {
        public static readonly string Url = Core.Configuration.ServerSettings.DefaultTelemetryUrl.ToString();
    }
}
