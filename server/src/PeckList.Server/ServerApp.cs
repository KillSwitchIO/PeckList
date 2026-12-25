using PeckList.Server.Calendars;
using PeckList.Server.Supporters;
using PeckList.Server.Push;
using PeckList.Server.Api;
using System.Reflection;
using Microsoft.AspNetCore.HttpOverrides;
using PeckList.Core;
using PeckList.Core.Configuration;
using PeckList.Server.Auth;
using PeckList.Server.Attachments;
using PeckList.Server.Audit;
using PeckList.Server.Logging;
using PeckList.Server.Mcp;
using PeckList.Core.Sync;
using PeckList.Core.Telemetry;

namespace PeckList.Server;

/// <summary>Composition root: services, middleware and endpoints of the one container.</summary>
public static partial class ServerApp
{
    /// <summary>The version with its build metadata: the commit it was built from in a release build.</summary>
    public static string FullVersion { get; } =
        typeof(ServerApp).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "0.0.0";

    public static string Version { get; } = FullVersion.Split('+')[0];

    /// <summary>Built by CI with its version stamped (the image, the native packages), not on a developer's machine.</summary>
    public static bool Stamped { get; } = typeof(ServerApp).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
        .Any(each => each.Key == "PeckListStamped" && each.Value == "true");

    /// <summary>The channel this build comes from: release, pre, edge or dev (any unstamped build).</summary>
    public static string Channel { get; } = Stamped ? TelemetryBuckets.ChannelOf(Version) : "dev";

    /// <summary>
    /// Whether the daily usage report is on when <c>TELEMETRY</c> isn't set: only for the builds
    /// people download (release and pre), never for dev and edge builds, which only tests run.
    /// </summary>
    public static bool TelemetryByDefault { get; } = TelemetryBuckets.OnByDefault(Channel);

    public static WebApplication Build(string[] args)
    {
        var builder = WebApplication.CreateBuilder(args);
        // Both do nothing unless the server runs under that service manager: a Windows service
        // (start/stop and the event log's lifetime messages), or a systemd Type=notify unit.
        builder.Host.UseWindowsService(options => options.ServiceName = "PeckList");
        builder.Host.UseSystemd();
        var config = builder.Configuration;
        // Configuration holds the environment variables (and test overrides); NAME_FILE works too.
        // Then CONFIG_FILE, then values saved on the admin settings page (spec: Server settings).
        var loaded = SettingsLoader.Load(
            new FileAwareSecretSource(key => config[key]),
            inContainer: config["DOTNET_RUNNING_IN_CONTAINER"] == "true");
        var settings = loaded.Settings;
        builder.Services.AddSingleton(loaded);
        builder.Services.AddSingleton(settings);
        builder.Services.AddSingleton(new LiveSettings(settings));

        // One provider for every log output (spec: Logging); its levels decide what is written.
        var logging = new LogPipeline(settings.Logging);
        logging.Redaction.AddSecrets([
            settings.AdminPassword, settings.DbConnectionString, config["CONFIG_KEY"],
            .. settings.OidcProviders.Select(provider => provider.ClientSecret),
        ]);
        builder.Logging.ClearProviders();
        builder.Logging.SetMinimumLevel(LogLevel.Trace);
        builder.Services.AddSingleton(logging);
        builder.Services.AddSingleton<ILoggerProvider>(_ => logging);

        builder.Services.AddHealthChecks().AddCheck<SharingHealthCheck>("sharing");
        builder.Services.AddSingleton(StartupWait.Default);
        builder.Services.AddEntityStore(settings);
        // After the store: its startup (migrations) runs before the admin is made.
        builder.Services.AddPeckListAuth(settings, loaded.Layers.Cipher);
        // The change notifier comes with calendar sync (PL-134), which it nudges.
        builder.Services.AddCalendars(loaded.Layers.Cipher);
        builder.Services.AddSingleton<PeckList.Core.Sharing.SharingState>();
        // The server's text (PL-148): the embedded catalogs, and each person's language.
        builder.Services.AddSingleton<PeckList.Core.Text.ITextCatalog>(PeckList.Core.Text.JsonTextCatalog.Embedded);
        builder.Services.AddSingleton<Text.ServerWords>();
        builder.Services.AddSingleton<ServerClock>();
        builder.Services.AddSingleton(provider => new PeckList.Core.Sharing.Friends(
            provider.GetRequiredService<PeckList.Core.Accounts.AccountService>(),
            provider.GetRequiredService<PeckList.Core.Accounts.IAccountStore>(),
            provider.GetRequiredService<SyncService>(),
            provider.GetRequiredService<PeckList.Core.Sharing.SharingState>(),
            provider.GetRequiredService<ServerClock>())
        {
            Host = settings.PublicUrl?.Host,
        });
        builder.Services.AddHostedService<SharingStartup>();
        builder.Services.AddHttpContextAccessor();
        builder.Services.AddSingleton<ISharingChangeSink, Audit.SharingAudit>();
        builder.Services.AddSingleton<BackgroundQueue>();
        builder.Services.AddHostedService(provider => provider.GetRequiredService<BackgroundQueue>());
        builder.Services.AddSingleton<PeckList.Core.Notifications.INotificationSink, NotificationRecorder>();
        builder.Services.AddHostedService<NotificationRetention>();
        builder.Services.AddSingleton<PeckList.Core.History.ITaskHistorySink, TaskHistoryRecorder>();
        builder.Services.AddHostedService<HistoryRetention>();
        // A push service that does not answer is given up on, so it holds no queued job long.
        // Public addresses only, and no redirects: a subscription's address comes from whoever is
        // signed in, and must not make the server reach into its own network (as with pictures).
        builder.Services.AddHttpClient("push", client => client.Timeout = TimeSpan.FromSeconds(10))
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
            {
                AllowAutoRedirect = false,
                ConnectCallback = Auth.PhotoAddresses.Connect(() => []),
            });
        // Provider pictures: public addresses (or the providers' own hosts) only, every redirect
        // checked again by ProviderPhoto (audit S2).
        builder.Services.AddHttpClient("photos").ConfigurePrimaryHttpMessageHandler(services => new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            ConnectCallback = Auth.PhotoAddresses.Connect(() =>
                services.GetRequiredService<LiveSettings>().Current.OidcProviders.Select(provider => provider.Authority.Host)),
        });
        builder.Services.AddHttpClient("updates", client =>
        {
            client.Timeout = TimeSpan.FromSeconds(20);
            client.DefaultRequestHeaders.UserAgent.ParseAdd($"PeckList/{Version}");
        });
        builder.Services.AddSingleton<IReleaseFeed, GitLabReleaseFeed>();
        builder.Services.AddSingleton<UpdateStatus>();
        builder.Services.AddHostedService<UpdateCheck>();
        builder.Services.AddHttpClient("telemetry", client =>
        {
            client.Timeout = TimeSpan.FromSeconds(30);
            client.DefaultRequestHeaders.UserAgent.ParseAdd($"PeckList/{Version}");
        });
        builder.Services.AddSingleton<ITelemetrySender, HttpTelemetrySender>();
        builder.Services.AddSingleton<ClientTelemetry>();
        builder.Services.AddSingleton<ICrashSender, HttpCrashSender>();
        builder.Services.AddSingleton<CrashReporting>();
        builder.Services.AddSingleton<TelemetryReport>();
        builder.Services.AddHostedService<TelemetryService>();
        builder.Services.AddSingleton<Auth.ProviderPhoto>();
        builder.Services.AddSingleton<VapidKeys>();
        builder.Services.AddSingleton<IPushSender, PushSender>();
        builder.Services.AddHostedService<PushContactCheck>();
        builder.Services.AddSingleton<PeckList.Core.Mail.IMailSender, Mail.SmtpMailSender>();
        builder.Services.AddSingleton<ReminderSender>();
        builder.Services.AddHostedService(provider => provider.GetRequiredService<ReminderSender>());
        builder.Services.AddSingleton<PeckList.Core.Sync.IEntityValidator>(_ => EntitySchema.Validator());
        builder.Services.AddSingleton<SyncService>();
        builder.Services.AddSingleton<PeckList.Core.Api.TaskQueries>();
        builder.Services.AddSingleton<PeckList.Core.Api.IQuickAddReader>(provider =>
            new Api.JsQuickAdd(new Api.JsQuickAddLimits(), provider.GetRequiredService<ILogger<Api.JsQuickAdd>>()));
        builder.Services.AddHostedService<Api.QuickAddPrewarm>();
        builder.Services.AddSingleton<TaskWrites>();
        builder.Services.AddSingleton<CliSignIns>();
        builder.Services.AddHostedService<CliSignInSweeper>();
        builder.Services.AddSingleton<PeckList.Core.Attachments.IAttachmentStore>(new Attachments.FileAttachmentStore(settings.AttachmentDir));
        builder.Services.AddSingleton<Attachments.UploadAllowance>();
        builder.Services.AddSingleton<PeckList.Core.Attachments.FileHolders>();
        builder.Services.AddHostedService<Attachments.AttachmentCleanup>();
        builder.Services.AddSingleton<PeckList.Core.Sharing.Groups>();
        builder.Services.AddSingleton<PeckList.Core.Sharing.Invites>();
        builder.Services.AddSingleton<PeckList.Core.Sharing.Ownership>();
        builder.Services.AddSingleton<PeckList.Core.Accounts.ServerGroupService>();
        builder.Services.AddSingleton<PeckList.Core.Sharing.ServerGroupProjection>();
        builder.Services.AddBackups(settings);
        builder.Services.AddSingleton(provider => new Core.Stats.StatsService(
            provider.GetRequiredService<Core.Stats.IStatsSource>(), provider.GetRequiredService<Core.Accounts.IAccountStore>(),
            provider.GetRequiredService<TimeProvider>()));
        builder.Services.AddSingleton<Audit.AuditLog>();
        builder.Services.AddHostedService(provider => provider.GetRequiredService<Audit.AuditLog>());
        builder.Services.AddHostedService<Audit.AuditRetention>();
        builder.Services.AddSupporterKeys();
        builder.Services.AddSingleton<AccountRemoval>();
        builder.Services.AddSingleton<StartOver>();
        builder.Services.AddSingleton<Auth.RoleLeases>();
        builder.Services.AddSingleton<Auth.RoleLeaseCheck>();
        builder.Services.AddHostedService(provider => provider.GetRequiredService<Auth.RoleLeaseCheck>());
        builder.Services.AddSingleton<Auth.OrphanedLinks>();
        builder.Services.AddHostedService(provider => provider.GetRequiredService<Auth.OrphanedLinks>());
        builder.Services.AddSingleton<Auth.OneTimeSecretPrune>();
        builder.Services.AddHostedService(provider => provider.GetRequiredService<Auth.OneTimeSecretPrune>());
        builder.Services.AddHostedService(provider => provider.GetRequiredService<AccountRemoval>());
        builder.Services.AddResponseHardening();
        builder.Services.AddDemoMode(settings);
        builder.Services.AddApiDocs();
        builder.Services.AddMcpConnector();
        builder.Services.Configure<ForwardedHeadersOptions>(options =>
        {
            options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
            // Walk back through trusted hops, a few at most (audit S6).
            options.ForwardLimit = ProxyTrust.ForwardLimit;
            options.KnownIPNetworks.Clear();
            options.KnownProxies.Clear();
            foreach (var network in ProxyTrust.Parse(settings.TrustedProxies, loaded.InContainer))
            {
                options.KnownIPNetworks.Add(network);
            }
        });

        var app = builder.Build();
        app.Services.GetRequiredService<GoogleConnect>().WarnIfNameTaken();
        if (loaded.PageLeftOut is { Count: > 0 } leftOut)
        {
            app.Logger.LogError("Some settings saved on the admin page were not used ({Settings}); the rest were: {Problem}",
                string.Join(", ", leftOut), loaded.PageProblem);
        }
        else if (loaded.PageProblem is { } problem)
        {
            app.Logger.LogError("Settings saved on the admin page were not used: {Problem}", problem);
        }
        if (string.IsNullOrWhiteSpace(settings.TrustedProxies))
        {
            app.Logger.LogWarning(
                "TRUSTED_PROXIES is not set: X-Forwarded-For and X-Forwarded-Proto are believed from {Networks}. " +
                "Behind a reverse proxy, set TRUSTED_PROXIES to its address so nothing else is believed.",
                string.Join(", ", ProxyTrust.Default(loaded.InContainer)));
        }
        if (loaded.Layers.Cipher is null && !settings.DemoMode)
        {
            // Said once at each start, as nothing else does: without it the keys that sign sessions
            // and lock the settings page's secrets sit readable in the database and every backup.
            app.Logger.LogWarning(
                "CONFIG_KEY is not set: the keys for sessions and for the secrets saved on the settings page are stored " +
                "unwrapped, so a copy of the database or a backup is enough to use them. " +
                "Make one with `pecklist config key` and set CONFIG_KEY (or CONFIG_KEY_FILE).");
        }
        if (settings.OidcProviders.Count > 0 && settings.PublicUrl is null)
        {
            app.Logger.LogWarning(
                "OIDC is on without PUBLIC_URL: sign-in callbacks use the address each request came in on. " +
                "Set PUBLIC_URL so it always matches the redirect URI registered with the provider.");
        }
        LogPipeline.UseLogContext(app, user: false);
        // Times every request; who made it is known by the time it is recorded.
        Audit.AuditLog.UseAuditLog(app);
        // Inside the access log, so the 500 is logged as before; the crash is kept for the admin too.
        app.UseServerCrashes();
        app.UseForwardedHeaders();
        app.UseResponseHardening(Analytics.ContentSecurityPolicy(settings.Umami));
        // Off, /mcp is simply not there, whatever the request carries.
        app.UseMcpGate();
        // After the forwarded headers, so the request's own address is the one people use. It also
        // refuses another site's page posting to /mcp. It cannot tell a DNS-rebound page from this
        // site, so the real guard there is that /mcp takes only a Bearer key, which no page holds.
        app.UseSameOriginGuard();
        // The task API answers every error as a problem, the 503s and 401s of what follows too.
        app.UseApiProblems();
        SharingStartup.UseSharingStartup(app);
        app.UseDemoMode(settings);
        app.UseAuthentication();
        app.UseImpersonation();
        app.UseApiKeyScopes();
        LogPipeline.UseLogContext(app, user: true);
        app.UseAuthorization();
        app.UseRateLimiter();
        app.UseApiDocs();

        app.MapHealthChecks("/healthz");
        app.MapApiDocs();
        app.MapGet("/api/info", (LiveSettings live) =>
            new ServerInfo("pecklist", Version, WorkspaceSchema.CurrentVersion, settings.TimeZoneChosen ? TimeZoneInfo.Local.Id : null, live.Current.AttachmentMaxMb,
                AppSignIn: settings.AuthMode != AuthMode.None, Demo: Demo.Info(settings), CalendarSync: live.Current.CalendarSync))
            .WithSummary("What this server is: its version, data schema, time zone, file size limit, and whether sign-in, demo mode and calendar sync are on");
        app.MapAuth();
        app.MapGroup("/api").RequireAuthorization().RequirePasswordChanged().EnsureProfiles().MapSync().MapFriends().MapAccount().MapStartOver().MapAccountEmail().MapAccountPasskeys().MapAttachments().MapNotifications().MapHistory().MapPush().MapProviderPicture().MapAppCheck().MapUpdates().MapApiKeys().MapClientTelemetry().MapCrashReports().MapAccountSupporter().MapCalendars();
        app.MapGroup("/api/v1").RequireAuthorization().RequirePasswordChanged().EnsureProfiles().MapTaskApi();
        app.MapGoogleCalendar();
        app.MapCliSignIn();
        app.MapMcpConnector();
        app.MapGroup("/api/admin").RequireAuthorization().RequirePasswordChanged().MapAdmin().MapAdminEmail().MapAdminPasskeys().MapSettings().MapBackups().MapLogging().MapAudit().MapStats().MapSetup().MapTelemetry().MapAdminCrashReports().MapAdminSupporter();

        var webRoot = settings.WebRoot ?? Path.Combine(AppContext.BaseDirectory, "wwwroot");
        app.UseStaticSite(webRoot, app.Logger, noindex: settings.DemoMode, umami: settings.Umami);
        return app;
    }
}

public static partial class ServerApp
{
    /// <summary>This server's address as the request sees it: PUBLIC_URL, else the request's own.</summary>
    public static string Origin(HttpContext context) =>
        context.RequestServices.GetRequiredService<ServerSettings>().PublicUrl?.ToString().TrimEnd('/')
        ?? $"{context.Request.Scheme}://{context.Request.Host}";

    /// <summary>
    /// The address to put in links people are given (friend links, sign-in links, invites, the
    /// return from a provider's sign-out): PUBLIC_URL, else the request's own only when it names a
    /// home network (<see cref="IsHomeNetworkHost"/>). Null otherwise: a request's Host can say
    /// anything, and a link must not lead somewhere else (audit S16).
    /// </summary>
    public static string? LinkOrigin(HttpContext context)
    {
        if (context.RequestServices.GetRequiredService<ServerSettings>().PublicUrl is { } publicUrl) return publicUrl.ToString().TrimEnd('/');
        return IsHomeNetworkHost(context.Request.Host.Host) ? $"{context.Request.Scheme}://{context.Request.Host}" : null;
    }

    /// <summary>
    /// A name or address only a home or private network uses: localhost, a loopback, private,
    /// shared (100.64/10, which Tailscale and NetBird give their devices) or link-local address, an
    /// IPv6 unique local (fc00::/7, Tailscale's included) or link-local one, a name with no dot, one
    /// under .local, .lan, .home.arpa or .internal, or a Tailscale or NetBird default name (.ts.net,
    /// .netbird.cloud, .netbird.selfhosted). A custom tailnet or Headscale domain cannot be told
    /// from a public one, so it needs PUBLIC_URL. A name here can still be anyone's (ts.net
    /// subdomains are free): use it only for links that go back to the requester, never for a
    /// cookie, CORS or trust decision.
    /// </summary>
    public static bool IsHomeNetworkHost(string host)
    {
        var name = host.Trim('[', ']').TrimEnd('.');
        if (name.Length == 0) return false;
        if (System.Net.IPAddress.TryParse(name, out var address))
        {
            if (System.Net.IPAddress.IsLoopback(address)) return true;
            if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
            if (address.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6)
            {
                return address.IsIPv6LinkLocal || address.IsIPv6UniqueLocal || address.IsIPv6SiteLocal;
            }
            var bytes = address.GetAddressBytes();
            return bytes[0] == 10
                || (bytes[0] == 172 && bytes[1] is >= 16 and <= 31)
                || (bytes[0] == 192 && bytes[1] == 168)
                || (bytes[0] == 169 && bytes[1] == 254)
                || (bytes[0] == 100 && bytes[1] is >= 64 and <= 127);
        }
        if (!name.Contains('.')) return true;
        string[] homeSuffixes = [".localhost", ".local", ".lan", ".home.arpa", ".internal", ".ts.net", ".netbird.cloud", ".netbird.selfhosted"];
        return homeSuffixes.Any(suffix => name.EndsWith(suffix, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>The answer when a link is asked for and <see cref="LinkOrigin"/> has none.</summary>
    public static IResult PublicUrlRequired() => Results.Conflict(new AdminError("public_url_required",
        "Set PUBLIC_URL to this server's address first: links are only made from the address a request came in on for home-network names."));

    /// <summary>
    /// Stop the server once the answer is out (a restart to apply settings, or to restore a backup).
    /// A container with a restart policy (<c>restart: unless-stopped</c>) comes back on its own.
    /// </summary>
    public static void StopSoon(IHostApplicationLifetime lifetime) =>
        _ = Task.Delay(500).ContinueWith(_ => lifetime.StopApplication(), TaskScheduler.Default);
}

/// <summary>
/// What clients check before syncing: which app and schema version this server runs.
/// <paramref name="TimeZone"/>: the server's when the operator set <c>TZ</c>, the default for people who
/// pick none. Otherwise null, and apps use the device's.
/// <paramref name="AppSignIn"/>: the Android app may sign in and link providers through a browser
/// tab (<c>/auth/app/*</c>); the app checks it, since an older server has no such pages.
/// <paramref name="Demo"/>: set on a demo server, for the app's banner (PL-117).
/// <paramref name="CalendarSync"/>: <c>CALENDAR_SYNC</c> is on, so the app offers Settings &gt; Calendars and shows events (PL-134).
/// </summary>
public sealed record ServerInfo(string Name, string Version, int SchemaVersion, string? TimeZone = null, int? AttachmentMaxMb = null,
    bool AppSignIn = false, DemoInfo? Demo = null, bool CalendarSync = false);
