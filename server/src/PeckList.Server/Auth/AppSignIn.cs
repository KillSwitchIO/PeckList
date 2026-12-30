using System.Buffers.Text;
using System.Globalization;
using System.Net;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using PeckList.Core;
using PeckList.Core.Accounts;
using PeckList.Core.Audit;
using PeckList.Core.Configuration;
using PeckList.Server.Audit;

namespace PeckList.Server.Auth;

/// <summary>
/// Signing in to the Android app with an identity provider (ADR-0017). The app cannot run the
/// provider in its WebView (passkeys do not work there, and some providers refuse embedded
/// browsers), so it opens <c>/auth/app/handoff</c> in a browser tab with a PKCE-style challenge.
/// The person signs in there if they are not already, then confirms on a page of ours; the browser
/// goes back to the app with a one-time code, and the app redeems it with the matching verifier in
/// its own WebView. The new session is a copy of the browser's, so a provider session still ends
/// when it should (<c>OIDC_&lt;NAME&gt;_SESSION_HOURS</c>).
/// <para>
/// The confirmation is the point: without it, any app on the phone could open the handoff in a
/// browser tab and quietly receive a session for whoever is signed in there.
/// </para>
/// </summary>
public static partial class AppSignIn
{
    public const string Kind = "app-handoff";
    public const string LinkKind = "app-link";
    public static readonly TimeSpan CodeLifetime = TimeSpan.FromMinutes(2);

    /// <summary>A link back from the provider, waiting for Continue on its confirm page.</summary>
    public const string LinkConfirmKind = "app-link-confirm";

    /// <summary>How long that confirm page waits.</summary>
    public static readonly TimeSpan LinkConfirmLifetime = TimeSpan.FromMinutes(10);
    private const string Purpose = "pecklist.app-handoff.v1";

    /// <summary>PKCE S256: 32 bytes of SHA-256 as unpadded base64url.</summary>
    [GeneratedRegex("^[A-Za-z0-9_-]{43}$")]
    private static partial Regex ChallengePattern();

    /// <summary>A reverse-domain app scheme (<c>com.example.app</c>): never http, https or javascript.</summary>
    [GeneratedRegex("^[a-z][a-z0-9]*(\\.[a-z0-9_]+)+$")]
    private static partial Regex SchemePattern();

    private sealed record Handoff(string Challenge, DateTimeOffset Expires, string ReturnUrl, string Ticket);

    /// <summary>Linking a provider account from the app: who, with which provider, and where to report back.</summary>
    private sealed record LinkStart(string AccountId, string Provider, string Scheme, DateTimeOffset Expires);

    private sealed record LinkWaiting(string AccountId, string Provider, string Scheme, ExternalIdentity Identity, DateTimeOffset Expires);

    public sealed record LinkStartRequest(string? Provider, string? Scheme);

    /// <summary><paramref name="Url"/>: where the app's browser tab starts linking (a path on this server).</summary>
    public sealed record LinkStartResult(string Url);

    public static void MapAppSignIn(this RouteGroupBuilder auth, ServerSettings settings)
    {
        // Step 1, in the browser tab: sign in with the provider if needed, then ask to confirm.
        auth.MapGet("/app/handoff", async (string? provider, string? challenge, string? scheme, string? returnUrl, string? invite, string? fresh,
            HttpContext context) =>
        {
            if (!ValidRequest(challenge, scheme)) return Results.BadRequest(new AuthError("invalid_request"));
            // Signed in or not, a provider this server does not have gets no confirm page (audit S17).
            if (provider is not null && provider != PasskeyEndpoints.ProviderName && settings.Provider(provider) is null) return Results.NotFound();
            var session = await context.AuthenticateAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            // fresh=1 (shell api 9): the app wants a sign-in that happens now, to show it is the person
            // (deleting their account). This tab's session would hand over its old sign-in time, so it ends.
            var again = await AuthSetup.EndForFreshSignInAsync(context, fresh);
            if (again || session.Principal?.Identity?.IsAuthenticated != true)
            {
                var here = AuthSetup.WithoutFresh(context.Request);
                // A passkey: the web sign-in page in this tab, then back here to confirm (PL-123).
                if (provider == PasskeyEndpoints.ProviderName)
                {
                    return Results.Redirect($"/login?passkey=1&returnUrl={Uri.EscapeDataString(here)}");
                }
                if (settings.Provider(provider) is not { Name: var name }) return Results.NotFound();
                var login = $"/auth/oidc/{Uri.EscapeDataString(name)}/login?returnUrl={Uri.EscapeDataString(here)}";
                if (!string.IsNullOrWhiteSpace(invite)) login += $"&invite={Uri.EscapeDataString(invite)}";
                if (again) login += "&fresh=1";
                return Results.Redirect(login);
            }
            var user = session.Principal;
            Protect(context, scheme!);
            return Results.Content(ConfirmPage(user.FindFirstValue(ClaimTypes.Name) ?? "", challenge!, scheme!, ReturnUrls.Safe(returnUrl)),
                "text/html; charset=utf-8");
        });

        // Step 2, the confirm button: a one-time code, and back to the app.
        auth.MapPost("/app/handoff", async (HttpContext context, ISecretStore secrets, IDataProtectionProvider protection, TimeProvider time) =>
        {
            if (await context.Request.TryReadFormAsync(context.RequestAborted) is not { } form) return Results.BadRequest(new AuthError("invalid_request"));
            string challenge = form["challenge"].ToString(), scheme = form["scheme"].ToString();
            if (!ValidRequest(challenge, scheme) || !SameOriginGuard.Allows(context)) return Results.BadRequest(new AuthError("invalid_request"));
            var session = await context.AuthenticateAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            if (session.Principal?.Identity?.IsAuthenticated != true || session.Ticket is null) return Results.Unauthorized();
            Note(context, session.Principal);

            var code = Tokens.New();
            var ticket = Convert.ToBase64String(TicketSerializer.Default.Serialize(session.Ticket));
            var handoff = new Handoff(challenge, time.GetUtcNow() + CodeLifetime, ReturnUrls.Safe(form["returnUrl"].ToString()), ticket);
            var sealedValue = protection.CreateProtector(Purpose).Protect(JsonSerializer.Serialize(handoff));
            await secrets.PutAsync(Kind, Tokens.Hash(code), sealedValue, context.RequestAborted);
            Protect(context, scheme);
            return Results.Redirect($"{scheme}://auth?code={code}");
        }).Audited("auth.app-handoff", targetRoute: null);

        // Step 3, in the app's WebView: the code and the verifier make a session there.
        auth.MapPost("/app/redeem", async (HttpContext context, ISecretStore secrets, IDataProtectionProvider protection, TimeProvider time) =>
        {
            if (await context.Request.TryReadFormAsync(context.RequestAborted) is not { } form) return Results.BadRequest(new AuthError("invalid_request"));
            var handoff = await TakeAsync<Handoff>(secrets, protection, Kind, form["code"].ToString(), context.RequestAborted);
            var verifier = form["verifier"].ToString();
            if (handoff is null || handoff.Expires <= time.GetUtcNow() || verifier.Length < 43 || ChallengeOf(verifier) != handoff.Challenge)
            {
                context.Audit().Outcome = AuditOutcome.Failed;
                context.Audit().Anonymous = true;
                return Results.Redirect("/login?error=app_sign_in_failed");
            }
            var ticket = TicketSerializer.Default.Deserialize(Convert.FromBase64String(handoff.Ticket))!;
            Note(context, ticket.Principal);
            // A fresh issue time, the browser session's end: a provider session still ends on time.
            ticket.Properties.IssuedUtc = time.GetUtcNow();
            await context.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, ticket.Principal, ticket.Properties);
            return Results.Redirect(handoff.ReturnUrl);
        }).RequireRateLimiting(AuthSetup.LoginRateLimit).Audited("auth.app-signed-in", targetRoute: null);

        // Linking a provider account from the app's Settings. The browser tab the provider runs in is
        // not signed in as the app is, so the app first asks, with its own session, for a one-time
        // code; the tab trades it for the provider's sign-in, marked (in the protected OIDC state) as
        // a link for that account, and OidcSetup sends the outcome back to <scheme>://link.
        auth.MapPost("/app/link-start", async (LinkStartRequest request, ClaimsPrincipal user, ISecretStore secrets,
            IDataProtectionProvider protection, TimeProvider time, HttpContext context) =>
        {
            var provider = request.Provider == PasskeyEndpoints.ProviderName ? PasskeyEndpoints.ProviderName
                // Connecting Google Calendar rides this hand-off under its own name (PL-134), unless a real provider holds it.
                : request.Provider == Calendars.GoogleConnect.LinkName && settings.Provider(request.Provider) is null ? Calendars.GoogleConnect.LinkName
                : settings.Provider(request.Provider)?.Name;
            if (provider is null) return Results.NotFound();
            if (request.Scheme is not { } scheme || !SchemePattern().IsMatch(scheme)) return Results.BadRequest(new AuthError("invalid_request"));
            // Adding a passkey asks the same of the app as of the web page: a recent sign-in.
            if (provider == PasskeyEndpoints.ProviderName && !AccountEndpoints.SignedInRecently(user, time)) return PasskeyEndpoints.SignInAgain();
            var code = Tokens.New();
            var start = new LinkStart(user.UserId(), provider, scheme, time.GetUtcNow() + CodeLifetime);
            await secrets.PutAsync(LinkKind, Tokens.Hash(code),
                protection.CreateProtector(Purpose).Protect(JsonSerializer.Serialize(start)), context.RequestAborted);
            return Results.Ok(new LinkStartResult($"/auth/app/link?code={code}"));
        }).RequireAuthorization();

        auth.MapGet("/app/link", async (string? code, ISecretStore secrets, IDataProtectionProvider protection, TimeProvider time, HttpContext context) =>
        {
            var start = await TakeAsync<LinkStart>(secrets, protection, LinkKind, code ?? "", context.RequestAborted);
            var passkey = start?.Provider == PasskeyEndpoints.ProviderName;
            var calendar = start?.Provider == Calendars.GoogleConnect.LinkName && settings.Provider(start.Provider) is null;
            if (start is null || start.Expires <= time.GetUtcNow() || (!passkey && !calendar && settings.Provider(start.Provider) is null))
            {
                return LinkExpired();
            }
            // Adding a passkey: a page in this tab that needs no session here, then back to the app.
            if (passkey) return Results.Redirect(await PasskeyEndpoints.EnrolLink(start.AccountId, start.Scheme, secrets, protection, time, context.RequestAborted));
            // Connecting Google Calendar: its own sign-in in this tab, back to the app through <scheme>://link.
            if (calendar) return await context.RequestServices.GetRequiredService<Calendars.GoogleConnect>().BeginAsync(context, start.AccountId, start.Scheme);
            return Results.Challenge(OidcSetup.LinkProperties(start.AccountId, start.Scheme), [OidcSetup.Scheme(start.Provider)]);
        });

        // The Continue button of the link's confirm page (AskToLinkAsync): now the accounts are linked.
        auth.MapPost("/app/link-confirm", async (HttpContext context, ISecretStore secrets, IDataProtectionProvider protection, TimeProvider time,
            ExternalSignIn signIn, IAccountStore accounts) =>
        {
            // Before the code is taken: another site's form must not use it up either.
            if (await context.Request.TryReadFormAsync(context.RequestAborted) is not { } form || !SameOriginGuard.Allows(context))
            {
                return Results.BadRequest(new AuthError("invalid_request"));
            }
            var note = context.Audit();
            note.Anonymous = true;
            var waiting = await TakeAsync<LinkWaiting>(secrets, protection, LinkConfirmKind, form["code"].ToString(), context.RequestAborted);
            if (waiting is null || waiting.Expires <= time.GetUtcNow())
            {
                note.Outcome = AuditOutcome.Failed;
                return LinkExpired();
            }
            Protect(context, waiting.Scheme);
            IResult Back(string outcome) => Results.Redirect($"{waiting.Scheme}://link?result={outcome}");
            note.On(null, waiting.Identity.Username ?? waiting.Identity.Subject);
            if (settings.Provider(waiting.Provider) is not { } provider
                || await accounts.FindByIdAsync(waiting.AccountId, context.RequestAborted) is not { Disabled: false } account)
            {
                note.Outcome = AuditOutcome.Denied;
                return Back("failed");
            }
            note.Anonymous = false;
            note.Actor(account);
            var result = await signIn.LinkAsync(provider, waiting.Identity, waiting.AccountId, context.RequestAborted);
            var outcome = result switch
            {
                LinkResult.Linked => "linked",
                LinkResult.Taken => "taken",
                _ => "not_allowed",
            };
            note.Outcome = result == LinkResult.Linked ? AuditOutcome.Ok : AuditOutcome.Refused;
            note.Detail = $"{provider.Name}: {outcome}";
            return Back(outcome);
        }).RequireRateLimiting(AuthSetup.LoginRateLimit).Audited("auth.oidc-linked", targetRoute: null);
    }

    private static IResult LinkExpired() => Results.Content(
        "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">" +
        "<title>Link expired</title><p style=\"font:16px system-ui;padding:24px\">This link has expired. " +
        "Close this tab and press Link again in the PeckList app.</p>",
        "text/html; charset=utf-8", statusCode: StatusCodes.Status400BadRequest);

    /// <summary>
    /// The link's confirm page, written as the answer to the provider's callback: which provider
    /// account goes to which PeckList account, with one Continue button. Nothing is linked until it
    /// is pressed; what was signed in waits under a one-time code in the page's form.
    /// </summary>
    internal static async Task AskToLinkAsync(HttpContext context, OidcProviderSettings provider, ExternalIdentity identity, Account account,
        string scheme, string? signedInHere)
    {
        var services = context.RequestServices;
        var code = Tokens.New();
        var waiting = new LinkWaiting(account.Id, provider.Name, scheme, identity, services.GetRequiredService<TimeProvider>().GetUtcNow() + LinkConfirmLifetime);
        await services.GetRequiredService<ISecretStore>().PutAsync(LinkConfirmKind, Tokens.Hash(code),
            services.GetRequiredService<IDataProtectionProvider>().CreateProtector(Purpose).Protect(JsonSerializer.Serialize(waiting)), context.RequestAborted);
        static string E(string text) => WebUtility.HtmlEncode(text);
        var who = identity.Username ?? identity.Email ?? identity.DisplayName ?? identity.Subject;
        var text = $"Link the {E(provider.DisplayName)} account <strong>{E(who)}</strong> to the PeckList account "
            + $"<strong>{E(account.Username)}</strong>? Signing in with it will then open that PeckList account. "
            + "If you did not just ask for this in the PeckList app, close this tab.";
        // Signed in here as someone else: say so, so a link someone else began stands out.
        if (signedInHere is { Length: > 0 }) text += $"<br><br>You're signed in here as <strong>{E(signedInHere)}</strong>.";
        Protect(context, scheme);
        context.Response.ContentType = "text/html; charset=utf-8";
        await context.Response.WriteAsync(ConfirmationPage("Link this account?", text, "/auth/app/link-confirm", ("code", code)), context.RequestAborted);
    }

    /// <summary>What a code stands for, used up whatever happens next; null when unknown or used.</summary>
    private static async Task<T?> TakeAsync<T>(ISecretStore secrets, IDataProtectionProvider protection, string kind, string code, CancellationToken cancellation)
        where T : class
    {
        if (code.Length is 0 or > 100) return null;
        // Taken, not marked: a used code leaves no row, and two tries at once cannot both have it.
        var stored = await secrets.TakeAsync(kind, Tokens.Hash(code), cancellation);
        if (string.IsNullOrEmpty(stored)) return null;
        try
        {
            return JsonSerializer.Deserialize<T>(protection.CreateProtector(Purpose).Unprotect(stored));
        }
        catch (CryptographicException)
        {
            return null;
        }
    }

    /// <summary>When a stored hand-off or link code runs out; null when it cannot be read.</summary>
    public static DateTimeOffset? ExpiresOf(IDataProtectionProvider protection, string stored) =>
        ProtectedExpiry(protection.CreateProtector(Purpose), stored);

    /// <summary>The <c>Expires</c> of a protected JSON value; null when it cannot be read.</summary>
    public static DateTimeOffset? ProtectedExpiry(IDataProtector protector, string stored)
    {
        try
        {
            using var json = JsonDocument.Parse(protector.Unprotect(stored));
            return json.RootElement.TryGetProperty("Expires", out var expires) && expires.TryGetDateTimeOffset(out var at) ? at : null;
        }
        catch (Exception error) when (error is CryptographicException or JsonException or FormatException)
        {
            return null;
        }
    }

    private static void Note(HttpContext context, ClaimsPrincipal user)
    {
        var note = context.Audit();
        note.ActorId = user.UserId();
        note.ActorName = user.FindFirstValue(ClaimTypes.Name);
    }

    public static string ChallengeOf(string verifier) => Base64Url.EncodeToString(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));

    private static bool ValidRequest(string? challenge, string? scheme) =>
        challenge is not null && ChallengePattern().IsMatch(challenge) && scheme is not null && SchemePattern().IsMatch(scheme);

    /// <summary>Not framed (the button must not be clicked through another page), no script, and the form may only lead back to the app.</summary>
    private static void Protect(HttpContext context, string scheme)
    {
        var headers = context.Response.Headers;
        headers.ContentSecurityPolicy = $"default-src 'none'; style-src 'unsafe-inline'; form-action 'self' {scheme}:; frame-ancestors 'none'; base-uri 'none'";
        headers.XFrameOptions = "DENY";
        headers.CacheControl = "no-store";
        // Not no-referrer: under it Chrome sends "Origin: null" with the form, which SameSite refuses.
        headers["Referrer-Policy"] = "same-origin";
    }

    /// <summary>The PeckList app's IDs, new and old (PL-070): their URL schemes are the IDs.</summary>
    internal static readonly IReadOnlySet<string> PeckListApps = new HashSet<string>(StringComparer.Ordinal)
    {
        "com.pecklist.app",
        "com.killswitch10.pecklist",
    };

    /// <summary>
    /// The confirm page names the app the session goes to. Any reverse-domain scheme is taken (forks
    /// and builds of one's own), so another app could open this hand-off itself: the person must see
    /// that it is not PeckList before one tap gives it their session.
    /// </summary>
    private static string ConfirmPage(string username, string challenge, string scheme, string returnUrl)
    {
        var who = $"You are signed in as <strong>{WebUtility.HtmlEncode(username)}</strong>.";
        var (heading, text) = PeckListApps.Contains(scheme)
            ? ("Open PeckList on this device?", $"{who} Continue to sign in to the PeckList app with this account. ")
            : ("Sign in to another app?",
                $"{who} The app <strong>{WebUtility.HtmlEncode(scheme)}</strong> asks to sign in with this account. "
                + "It is not the PeckList app: continue only if you installed it yourself and trust it. ");
        return ConfirmationPage(heading, text + "If you did not just ask for this, close this tab.", "/auth/app/handoff",
            ("challenge", challenge), ("scheme", scheme), ("returnUrl", returnUrl));
    }

    /// <summary>
    /// One of our confirm pages, in the app's own look: a heading, a line (HTML the caller has
    /// escaped) and a form of hidden fields with one Continue button that posts to <paramref name="action"/>.
    /// </summary>
    internal static string ConfirmationPage(string heading, string textHtml, string action, params (string Name, string Value)[] fields)
    {
        static string E(string text) => WebUtility.HtmlEncode(text);
        var inputs = string.Concat(fields.Select(field => $"<input type=\"hidden\" name=\"{E(field.Name)}\" value=\"{E(field.Value)}\">\n    "));
        return string.Create(CultureInfo.InvariantCulture, $$"""
            <!doctype html>
            <html lang="en">
            <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>{{E(heading)}}</title>
            <style>
              :root { color-scheme: light dark; --bg: #FAFAF7; --card: #FFFFFF; --text: #1F2421; --muted: #5E6662; --line: #DADDD8; --accent: #548149; --on-accent: #FFFFFF; }
              @media (prefers-color-scheme: dark) { :root { --bg: #151816; --card: #1D211F; --text: #E6E9E6; --muted: #A3ABA7; --line: #333A36; --accent: #94B38C; --on-accent: #0F1A0D; } }
              body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; padding: 16px; box-sizing: border-box; }
              main { width: 100%; max-width: 380px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 28px 24px; box-sizing: border-box; }
              h1 { font-size: 1.375rem; margin: 0 0 4px; }
              p { color: var(--muted); margin: 0 0 24px; font-size: 0.875rem; }
              strong { color: var(--text); }
              button { width: 100%; border: 0; border-radius: 8px; padding: 12px 16px; font: inherit; font-weight: 600; background: var(--accent); color: var(--on-accent); cursor: pointer; }
            </style>
            </head>
            <body>
            <main>
              <h1>{{E(heading)}}</h1>
              <p>{{textHtml}}</p>
              <form method="post" action="{{E(action)}}">
                {{inputs}}<button type="submit">Continue</button>
              </form>
            </main>
            </body>
            </html>
            """);
    }
}
