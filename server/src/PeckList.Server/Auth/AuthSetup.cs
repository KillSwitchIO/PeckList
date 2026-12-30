using System.Globalization;
using System.Security.Claims;
using System.Text.Encodings.Web;
using System.Threading.RateLimiting;
using System.Xml.Linq;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.AspNetCore.DataProtection.Repositories;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using PeckList.Core.Accounts;
using PeckList.Core.Configuration;
using PeckList.Server.Audit;

namespace PeckList.Server.Auth;

/// <summary>
/// Who is calling. <c>AUTH_MODE=local</c>: an HttpOnly session cookie, checked against the account's
/// security stamp so a password change or a disabled account ends every session. <c>none</c>: every
/// request is the one admin.
/// </summary>
public static class AuthSetup
{
    public const string NoLoginScheme = "none";
    public const string LoginRateLimit = "login";

    /// <summary>The sign-in page fetching passkey options: sixty a minute per address, apart from the tries at signing in.</summary>
    public const string PasskeyOptionsRateLimit = "passkey-options";
    /// <summary>Per account: lookups by name or friend code, and saving the settings page (audit S13).</summary>
    public const string AccountRateLimit = "account";

    /// <summary>The admin settings save: its own <see cref="AccountPerMinute"/> a minute, so other use never fails a save.</summary>
    public const string SettingsRateLimit = "settings";
    /// <summary>How many <see cref="AccountRateLimit"/> requests an account may make a minute.</summary>
    public const int AccountPerMinute = 30;
    public const string StampClaim = "stamp";
    public const string MustChangeClaim = "must_change_password";

    /// <summary>How the session was made: <see cref="ByPassword"/>, <see cref="ByProvider"/>, <see cref="ByLink"/> or <see cref="ByPasskey"/>.</summary>
    public const string MethodClaim = "pecklist:method";

    public const string ByPassword = "password";
    public const string ByProvider = "provider";
    public const string ByLink = "link";
    public const string ByPasskey = "passkey";

    /// <summary>
    /// The longest a session lasts from its sign-in, however often it is used (audit S8): the
    /// cookie slides for <see cref="SessionIdle"/> of not being used, and ends after this either way.
    /// </summary>
    public static readonly TimeSpan SessionMaxAge = TimeSpan.FromDays(90);

    public static readonly TimeSpan SessionIdle = TimeSpan.FromDays(30);

    /// <summary>When the session was signed in to, in Unix seconds (<see cref="SessionMaxAge"/>).</summary>
    public const string SinceClaim = "pecklist:since";

    /// <summary>
    /// On a session from before <see cref="SinceClaim"/>: its sign-in time is when it was first seen
    /// since, not a sign-in, so it never counts as a recent sign-in (security review of self-delete, Low 1).
    /// </summary>
    public const string SinceAssumedClaim = "pecklist:since-assumed";

    /// <summary>
    /// On a provider session: when the provider last made the person prove who they are (the ID
    /// token's <c>auth_time</c>), as Unix seconds. A provider may sign them in here from a session of
    /// its own days old, so a recent sign-in goes by this, not <see cref="SinceClaim"/>, when the
    /// provider says (security review of the fresh sign-in, Low 1).
    /// </summary>
    public const string AuthTimeClaim = "pecklist:auth-time";

    public static IServiceCollection AddPeckListAuth(this IServiceCollection services, ServerSettings settings, ConfigCipher? configKey = null)
    {
        services.AddSingleton(TimeProvider.System);
        services.AddSingleton<IPasswordHasher, AspNetPasswordHasher>();
        services.AddSingleton(provider => new AccountService(
            provider.GetRequiredService<IAccountStore>(), provider.GetRequiredService<IPasswordHasher>(), provider.GetRequiredService<TimeProvider>())
        {
            DemoUsernames = settings.DemoMode ? settings.DemoAccounts.Select(each => each.Username).ToHashSet(StringComparer.Ordinal) : new HashSet<string>(),
        });
        services.AddSingleton<SignUpThrottle>();
        services.AddSingleton<LoginAttempts>();
        services.AddSingleton<ExternalSignIn>();
        services.AddSingleton<LoginLinks>();
        services.AddSingleton<AccountEmails>();
        services.AddSingleton<ProviderIcons>();
        services.AddSingleton<SignupInvites>();
        services.AddSingleton<SelfSignUp>();
        services.AddSingleton<Impersonations>();
        services.AddSingleton<ApiKeyService>();
        services.AddHostedService<ApiKeyRetention>();
        services.AddSingleton<OwnerAccount>();
        services.AddMemoryCache();
        services.AddSingleton(new StartupConsole(Console.Out));
        services.AddHostedService<AccountStartup>();

        // Cookie keys live in the database: restarts and new containers keep sessions valid, and a
        // PostgreSQL setup needs no volume for them.
        services.AddDataProtection().SetApplicationName("pecklist");
        services.AddOptions<KeyManagementOptions>()
            .Configure<Core.Accounts.ISecretStore>((options, secrets) => options.XmlRepository = new SecretStoreXmlRepository(secrets, configKey));

        if (settings.AuthMode == AuthMode.None)
        {
            services.AddAuthentication(NoLoginScheme)
                .AddScheme<AuthenticationSchemeOptions, NoLoginHandler>(NoLoginScheme, _ => { });
        }
        else
        {
            // A bearer API key (R-FB-157) or the session cookie, whichever the request carries.
            var authentication = services.AddAuthentication(ApiKeyAuth.Auto);
            authentication.AddApiKeys();
            authentication.AddCookie(options =>
                {
                    options.Cookie.Name = "pecklist_session";
                    options.Cookie.HttpOnly = true;
                    options.Cookie.SameSite = SameSiteMode.Lax;
                    // On an https address, never without Secure: a proxy that forgets X-Forwarded-Proto
                    // must not get the cookie sent over plain http (audit S8).
                    options.Cookie.SecurePolicy = settings.PublicUrl?.Scheme == Uri.UriSchemeHttps
                        ? CookieSecurePolicy.Always
                        : CookieSecurePolicy.SameAsRequest;
                    options.ExpireTimeSpan = SessionIdle;
                    options.SlidingExpiration = true;
                    // An API: answer 401/403 instead of redirecting to a login page.
                    options.Events.OnRedirectToLogin = context => Status(context, StatusCodes.Status401Unauthorized);
                    options.Events.OnRedirectToAccessDenied = context => Status(context, StatusCodes.Status403Forbidden);
                    options.Events.OnValidatePrincipal = ValidateStampAsync;
                });
            services.AddOidc(settings, authentication);
        }
        services.AddAuthorization(options =>
        {
            foreach (var permission in Enum.GetValues<Permission>())
            {
                options.AddPolicy(PolicyName(permission), policy => policy
                    .RequireAuthenticatedUser()
                    .RequireAssertion(context => context.User.AccountRole().Can(permission)));
            }
        });
        services.AddSingleton<Api.TaskWriteLimit>();
        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            // Say how long to wait at most (a fixed window gives its whole length); a refused try takes nothing.
            options.OnRejected = (rejected, _) =>
            {
                if (rejected.Lease.TryGetMetadata(MetadataName.RetryAfter, out var after)) RetryAfter(rejected.HttpContext.Response, after);
                return ValueTask.CompletedTask;
            };
            // Ten tries a minute per address, on top of the per-account lockout.
            options.AddPolicy(LoginRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                AddressKey(context),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(1) }));
            options.AddPolicy(PasskeyOptionsRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                "passkey-options:" + AddressKey(context),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(1) }));
            // Connecting a calendar makes the server dial the address given (PL-134): a few tries per
            // person, so the connect form is no free scanner of addresses near the server.
            options.AddPolicy(Calendars.CalendarEndpoints.ConnectRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                "calendar:" + (context.User.Identity?.IsAuthenticated == true ? "account:" + context.User.UserId() : "address:" + AddressKey(context)),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = Calendars.CalendarEndpoints.ConnectsPerWindow, Window = Calendars.CalendarEndpoints.ConnectWindow }));
            // Google's push calls (PL-134): Google calls once per change, so many from one address are someone else's.
            options.AddPolicy(Calendars.GoogleConnectEndpoints.PushRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                "calendar-push:" + AddressKey(context),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = Calendars.GoogleConnectEndpoints.PushesPerMinute, Window = TimeSpan.FromMinutes(1) }));
            // "Sync now" is a full run behind the server's one-at-a-time gate (PL-134, Security E3).
            options.AddPolicy(Calendars.CalendarEndpoints.SyncNowRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                "calendar-sync:" + (context.User.Identity?.IsAuthenticated == true ? "account:" + context.User.UserId() : "address:" + AddressKey(context)),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = Calendars.CalendarEndpoints.SyncsPerWindow, Window = Calendars.CalendarEndpoints.SyncNowWindow }));
            // The import preview lists a whole calendar at the provider (PL-134, decision 8).
            options.AddPolicy(Calendars.CalendarEndpoints.ImportPreviewRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                "calendar-preview:" + (context.User.Identity?.IsAuthenticated == true ? "account:" + context.User.UserId() : "address:" + AddressKey(context)),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = Calendars.CalendarEndpoints.PreviewsPerWindow, Window = Calendars.CalendarEndpoints.SyncNowWindow }));
            // Thirty a minute per account, shared by the endpoints that take it: far more than a person
            // typing, far too few to walk through names or friend codes (audit S13).
            options.AddPolicy(AccountRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                context.User.Identity?.IsAuthenticated == true
                    ? "account:" + context.User.UserId()
                    : "address:" + AddressKey(context),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = AccountPerMinute, Window = TimeSpan.FromMinutes(1) }));
            // The task API (PL-137): per account, all its keys and sessions together, so holding many
            // keys does not multiply it.
            static string Caller(HttpContext context) =>
                context.User.Identity?.IsAuthenticated == true ? "account:" + context.User.UserId()
                : "address:" + AddressKey(context);
            options.AddPolicy(Api.TaskApiEndpoints.ReadRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                "read:" + Caller(context),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = Api.TaskApiEndpoints.ReadsPerMinute, Window = TimeSpan.FromMinutes(1) }));
            // Writes take from a limiter of their own, which the MCP connector's write tools share.
            options.AddPolicy(Api.TaskApiEndpoints.WriteRateLimit, context => RateLimitPartition.Get(
                Api.TaskWriteLimit.KeyOf(context),
                key => context.RequestServices.GetRequiredService<Api.TaskWriteLimit>().For(key)));
            // Signing the CLI in: per address, as nobody is signed in yet.
            options.AddPolicy(Api.CliSignInEndpoints.StartRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                "cli-start:" + AddressKey(context),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = Api.CliSignInEndpoints.StartsPerMinute, Window = TimeSpan.FromMinutes(1) }));
            options.AddPolicy(Api.CliSignInEndpoints.PollRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                "cli-poll:" + AddressKey(context),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = Api.CliSignInEndpoints.PollsPerMinute, Window = TimeSpan.FromMinutes(1) }));
            options.AddPolicy(SettingsRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
                "settings:" + (context.User.Identity?.IsAuthenticated == true
                    ? context.User.UserId()
                    : AddressKey(context)),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = AccountPerMinute, Window = TimeSpan.FromMinutes(1) }));
        });
        return services;
    }

    /// <summary>
    /// Who a per-address limit counts: an IPv4 address as it is, an IPv6 one by its /64, the block
    /// one home or host is usually given, so a host can't step past a limit by changing the low bits.
    /// </summary>
    public static string AddressKey(HttpContext context) => AddressKey(context.Connection.RemoteIpAddress);

    public static string AddressKey(System.Net.IPAddress? address)
    {
        if (address is null) return "unknown";
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        if (address.AddressFamily != System.Net.Sockets.AddressFamily.InterNetworkV6) return address.ToString();
        var bytes = address.GetAddressBytes();
        Array.Clear(bytes, 8, 8);
        return new System.Net.IPAddress(bytes) + "/64";
    }

    /// <summary>A <c>Retry-After</c> header: whole seconds, rounded up, at least one.</summary>
    public static void RetryAfter(HttpResponse response, TimeSpan wait) =>
        response.Headers.RetryAfter = Math.Max(1, (long)Math.Ceiling(wait.TotalSeconds)).ToString(CultureInfo.InvariantCulture);

    /// <param name="method">How the person proved who they are (<see cref="MethodClaim"/>); null for requests that are no session.</param>
    /// <param name="since">When the session was signed in to (<see cref="SinceClaim"/>); now when not given.</param>
    public static ClaimsPrincipal Principal(Account account, string scheme, string? method = null, DateTimeOffset? since = null) => new(new ClaimsIdentity(
    [
        new Claim(ClaimTypes.NameIdentifier, account.Id),
        new Claim(SinceClaim, (since ?? DateTimeOffset.UtcNow).ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture)),
        new Claim(ClaimTypes.Name, account.Username),
        new Claim(ClaimTypes.Role, account.Role.Name()),
        new Claim(StampClaim, account.SecurityStamp),
        new Claim(MustChangeClaim, account.MustChangePassword ? "true" : "false"),
        .. method is null ? Array.Empty<Claim>() : [new Claim(MethodClaim, method)],
    ], scheme));

    /// <summary>
    /// Whether a session was made with a password. Sessions from before the method was recorded
    /// count as password sessions unless an identity provider made them.
    /// </summary>
    public static bool IsPasswordSession(ClaimsPrincipal user) =>
        user.FindFirstValue(MethodClaim) is { } method
            ? method == ByPassword
            : user.FindFirstValue(OidcSetup.ProviderClaim) is null;

    public static string UserId(this ClaimsPrincipal user) =>
        user.FindFirstValue(ClaimTypes.NameIdentifier) ?? throw new InvalidOperationException("not signed in");

    public static bool MustChangePassword(this ClaimsPrincipal user) => user.FindFirstValue(MustChangeClaim) == "true";

    public static Role AccountRole(this ClaimsPrincipal user) =>
        Roles.TryParse(user.FindFirstValue(ClaimTypes.Role), out var role) ? role : Role.User;

    public static string PolicyName(Permission permission) => $"permission:{permission}";

    /// <summary>Only callers whose role has <paramref name="permission"/> (spec: Accounts &amp; Admin, Roles).</summary>
    public static TBuilder RequirePermission<TBuilder>(this TBuilder builder, Permission permission)
        where TBuilder : IEndpointConventionBuilder =>
        builder.RequireAuthorization(PolicyName(permission)).WithMetadata(new RequiresPermission(permission));

    /// <summary>
    /// <c>fresh=1</c> on the start of a sign-in (<c>/auth/oidc/{name}/login</c>,
    /// <c>/auth/app/handoff</c>): the person is showing it is them (deleting their account needs a
    /// sign-in in the last few minutes), so this browser's session ends first and the sign-in really
    /// happens, rather than a session from long ago being reused. Only for a request the browser
    /// says came from this server's pages or the person themselves (<c>Sec-Fetch-Site</c>
    /// <c>same-origin</c> or <c>none</c>), so a link on another site cannot sign anyone out. A
    /// browser that does not say (a GET never carries Origin) gets the ordinary sign-in. True when it applies.
    /// </summary>
    public static async Task<bool> EndForFreshSignInAsync(HttpContext context, string? fresh)
    {
        if (fresh != "1" || context.Request.Headers["Sec-Fetch-Site"].ToString() is not ("same-origin" or "none")) return false;
        var session = await context.AuthenticateAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        if (session.Principal?.Identity?.IsAuthenticated == true)
        {
            await context.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        }
        return true;
    }

    /// <summary>This request's path and query without <c>fresh</c>: where a fresh sign-in comes back to.</summary>
    public static string WithoutFresh(HttpRequest request) =>
        request.Path + QueryString.Create(request.Query
            .Where(each => each.Key != "fresh")
            .SelectMany(each => each.Value.Select(value => KeyValuePair.Create(each.Key, value))));

    /// <summary>Forget the cached stamp and role, e.g. right after this process changed them.</summary>
    public static void ForgetStamp(IMemoryCache cache, string accountId) => cache.Remove(StampKey(accountId));

    /// <summary>
    /// A fresh cookie for the session that just changed its own account's stamp, so it carries on
    /// while the others end: the same way in and sign-in time as before, or <paramref name="since"/>
    /// when the person has just proved who they are. Only for a cookie session of that account
    /// (never an API key's request, and never an admin viewing as them).
    /// </summary>
    public static async Task CarryOnAsync(HttpContext context, ClaimsPrincipal user, Account account, DateTimeOffset? since = null)
    {
        if (user.Identity?.AuthenticationType != CookieAuthenticationDefaults.AuthenticationScheme || user.UserId() != account.Id) return;
        var before = long.TryParse(user.FindFirstValue(SinceClaim), NumberStyles.None, CultureInfo.InvariantCulture, out var seconds)
            ? DateTimeOffset.FromUnixTimeSeconds(seconds)
            : (DateTimeOffset?)null;
        var principal = Principal(account with { MustChangePassword = user.FindFirstValue(MustChangeClaim) == "true" },
            CookieAuthenticationDefaults.AuthenticationScheme, user.FindFirstValue(MethodClaim), since ?? before);
        var identity = (ClaimsIdentity)principal.Identity!;
        // What the sign-in itself said and Principal does not make: kept as they were.
        foreach (var kept in user.Claims.Where(claim => identity.FindFirst(claim.Type) is null)) identity.AddClaim(kept.Clone());
        // Proved just now: no longer a session whose sign-in time was only assumed, nor one that goes by the provider's old check.
        if (since is not null)
        {
            foreach (var old in identity.FindAll(claim => claim.Type is SinceAssumedClaim or AuthTimeClaim).ToList()) identity.RemoveClaim(old);
        }
        await context.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, principal, new AuthenticationProperties { IsPersistent = true });
    }

    private static string StampKey(string accountId) => $"stamp:{accountId}";

    private static Task Status(RedirectContext<CookieAuthenticationOptions> context, int status)
    {
        context.Response.StatusCode = status;
        return Task.CompletedTask;
    }

    /// <summary>
    /// End the session when the account is gone, disabled or its stamp changed, and pick up a new
    /// role without ending it (checked at most every 30 s).
    /// </summary>
    private static async Task ValidateStampAsync(CookieValidatePrincipalContext context)
    {
        var id = context.Principal?.FindFirstValue(ClaimTypes.NameIdentifier);
        var stamp = context.Principal?.FindFirstValue(StampClaim);
        var cache = context.HttpContext.RequestServices.GetRequiredService<IMemoryCache>();
        var accounts = context.HttpContext.RequestServices.GetRequiredService<IAccountStore>();
        var current = id is null ? null : await cache.GetOrCreateAsync(StampKey(id), async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromSeconds(30);
            var account = await accounts.FindByIdAsync(id, context.HttpContext.RequestAborted);
            // A role from ROLE_MAP nobody renewed in time goes now, whatever way the session began.
            if (account is not null)
            {
                account = await context.HttpContext.RequestServices.GetRequiredService<RoleLeases>().CheckAsync(account, context.HttpContext.RequestAborted);
            }
            return account is null || account.Disabled ? null : new SessionCheck(account.SecurityStamp, account.Role.Name());
        });
        // LOCAL_LOGIN=disabled ends password sessions at once (a live setting), not when they expire.
        var passwordsOff = context.Principal is { } session
            && context.HttpContext.RequestServices.GetRequiredService<LiveSettings>().Current.LocalLoginDisabled
            && IsPasswordSession(session);
        // However often it is used, a session ends SessionMaxAge after its sign-in (audit S8).
        var now = context.HttpContext.RequestServices.GetRequiredService<TimeProvider>().GetUtcNow();
        var since = long.TryParse(context.Principal?.FindFirstValue(SinceClaim), NumberStyles.None, CultureInfo.InvariantCulture, out var seconds)
            ? DateTimeOffset.FromUnixTimeSeconds(seconds)
            : (DateTimeOffset?)null;
        var tooOld = since is { } signedIn && now - signedIn > SessionMaxAge;
        if (current is null || current.Stamp != stamp || passwordsOff || tooOld)
        {
            context.RejectPrincipal();
            await context.HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return;
        }
        var principal = context.Principal!;
        if (since is null)
        {
            principal = WithAssumedSince(principal, now, context.Scheme.Name);
            context.ReplacePrincipal(principal);
            context.ShouldRenew = true;
        }
        if (principal.FindFirstValue(ClaimTypes.Role) != current.Role)
        {
            var claims = principal.Claims.Where(claim => claim.Type != ClaimTypes.Role)
                .Append(new Claim(ClaimTypes.Role, current.Role));
            context.ReplacePrincipal(new ClaimsPrincipal(new ClaimsIdentity(claims, context.Scheme.Name)));
            context.ShouldRenew = true;
        }
    }

    private sealed record SessionCheck(string Stamp, string Role);

    /// <summary>
    /// A session from before the limit: its count starts now, not at a sign-in nobody recorded, and
    /// it is marked so that it never passes for a recent sign-in.
    /// </summary>
    internal static ClaimsPrincipal WithAssumedSince(ClaimsPrincipal principal, DateTimeOffset now, string scheme) =>
        new(new ClaimsIdentity(
            principal.Claims
                .Append(new Claim(SinceClaim, now.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture)))
                .Append(new Claim(SinceAssumedClaim, "true")),
            scheme));

    /// <summary>The <c>server_secrets</c> kind the data protection keys are kept under.</summary>
    public const string DataProtectionKind = "dataprotection";

    /// <summary>
    /// Data protection keys (what session cookies are signed and sealed with) in the
    /// <c>server_secrets</c> table. With <c>CONFIG_KEY</c> set they are kept wrapped with it (audit
    /// S8), so a copy of the database alone cannot forge a session; keys stored plain before are
    /// wrapped the first time they are read. A wrapped key that will not open (no CONFIG_KEY, or
    /// another one) is left out: the server makes a new key, and people sign in again.
    /// </summary>
    private sealed class SecretStoreXmlRepository(Core.Accounts.ISecretStore secrets, ConfigCipher? configKey) : IXmlRepository
    {
        private const string Kind = DataProtectionKind;

        // The interface is synchronous; keys are read rarely (start, then on rotation).
        public IReadOnlyCollection<XElement> GetAllElements()
        {
            var elements = new List<XElement>();
            foreach (var (name, value) in secrets.ListAsync(Kind).GetAwaiter().GetResult())
            {
                if (ConfigCipher.IsEncrypted(value))
                {
                    if (configKey is null) continue;
                    try
                    {
                        elements.Add(XElement.Parse(configKey.Decrypt(value, "a session key")));
                    }
                    catch (SettingsException)
                    {
                        // Wrapped with another CONFIG_KEY.
                    }
                    continue;
                }
                elements.Add(XElement.Parse(value));
                if (configKey is not null) secrets.PutAsync(Kind, name, configKey.Encrypt(value)).GetAwaiter().GetResult();
            }
            return elements;
        }

        public void StoreElement(XElement element, string friendlyName)
        {
            var text = element.ToString(SaveOptions.DisableFormatting);
            secrets.PutAsync(Kind, friendlyName, configKey is null ? text : configKey.Encrypt(text)).GetAwaiter().GetResult();
        }
    }

    /// <summary>The account every request uses when AUTH_MODE is none (set at startup).</summary>
    public sealed class OwnerAccount
    {
        public Account? Account { get; set; }
    }

    private sealed class NoLoginHandler(
        IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder, OwnerAccount owner)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync() =>
            Task.FromResult(owner.Account is null
                ? AuthenticateResult.Fail("server still starting")
                : AuthenticateResult.Success(new AuthenticationTicket(Principal(owner.Account with { MustChangePassword = false }, NoLoginScheme), NoLoginScheme)));
    }

    /// <summary>After migrations: the admin (local) or the owner (none).</summary>
    private sealed class AccountStartup(
        AccountService accounts, IAccountStore store, ExternalSignIn signIn, AuditLog audit, ServerSettings settings,
        OwnerAccount owner, StartupConsole console, ILogger<AccountStartup> logger)
        : IHostedService
    {
        public async Task StartAsync(CancellationToken cancellation)
        {
            // Who was a super admin before, so a promotion below is told (Y4).
            var before = (await store.ListAsync(cancellation)).ToDictionary(each => each.Id, each => each.Role, StringComparer.Ordinal);
            await StartAccountsAsync(cancellation);
            foreach (var account in await store.ListAsync(cancellation))
            {
                if (account.Role != Role.SuperAdmin || !before.TryGetValue(account.Id, out var was) || was == Role.SuperAdmin) continue;
                audit.RecordEvent(null, "auth.super-admin-restored", null, "system", account.Id, account.Username,
                    $"was {was.Name()}: no active super admin was left");
                logger.LogWarning("No active super admin was left, so {Username} (was {Role}) is one now.", account.Username, was.Name());
            }
        }

        private async Task StartAccountsAsync(CancellationToken cancellation)
        {
            if (settings.AuthMode == AuthMode.None)
            {
                owner.Account = await accounts.EnsureOwnerAsync(cancellation);
                logger.LogWarning("AUTH_MODE=none: no login. Anyone who can reach this server has full access to its data.");
                return;
            }
            var admin = await store.FindByUsernameAsync(AccountService.AdminUsername, cancellation);
            var withoutPassword = admin is { PasswordHash: null };
            var otherWayIn = withoutPassword && await signIn.CanSignInAsync(admin!, cancellation);
            var password = await accounts.EnsureAdminAsync(settings.AdminPassword, otherWayIn, cancellation);
            var source = settings.AdminPassword is null ? "source=generated" : "source=setting";
            if (withoutPassword && !otherWayIn) audit.RecordSystem("auth.admin-password-given", detail: source);
            if (admin is null && await store.FindByUsernameAsync(AccountService.AdminUsername, cancellation) is not null)
            {
                audit.RecordSystem("auth.admin-created", detail: source);
                // A generated password says so below.
                if (password is null) logger.LogWarning("Admin account {Username} created from ADMIN_PASSWORD.", AccountService.AdminUsername);
            }
            if (password is not null)
            {
                // Shown once, on purpose (spec: Accounts & Admin, Default admin). Straight to the
                // console: `docker logs` shows it, but log files and log servers never get the
                // password (the log pipeline would only mask it anyway).
                console.Write(
                    "\n============================================================\n" +
                    "  PeckList admin account created\n" +
                    $"    username: {AccountService.AdminUsername}\n" +
                    $"    password: {password}\n" +
                    "  Log in and change it. This is shown only once.\n" +
                    "============================================================\n");
                logger.LogWarning(
                    "Admin account {Username} created; its password was printed once to the console (docker logs). It must be changed at the first login.",
                    AccountService.AdminUsername);
            }
        }

        public Task StopAsync(CancellationToken cancellation) => Task.CompletedTask;
    }
}

/// <summary>
/// The process's own console, for the one thing that must reach the operator but never a log: the
/// generated first admin password.
/// </summary>
public sealed class StartupConsole(TextWriter writer)
{
    private readonly Lock gate = new();

    public void Write(string text)
    {
        lock (gate)
        {
            writer.Write(text);
            writer.Flush();
        }
    }
}

/// <summary>Endpoint metadata naming the permission it needs (lets tests check every admin endpoint has one).</summary>
public sealed record RequiresPermission(Permission Permission);
