using System.Globalization;
using System.Security.Claims;
using System.Text.Json.Nodes;
using PeckList.Core;
using PeckList.Core.Push;
using PeckList.Core.Sharing;
using PeckList.Core.Storage;
using PeckList.Core.Sync;
using PeckList.Core.Tasks;
using PeckList.Core.Text;
using PeckList.Server.Auth;

namespace PeckList.Server.Push;

public sealed record PushKey(string PublicKey);

public sealed record PushKeys(string? P256dh, string? Auth);

/// <summary>A browser's subscription as <c>PushSubscription.toJSON()</c> gives it.</summary>
/// <summary><paramref name="Clock24"/>: the clock this browser reads by its own default (schema 22); absent from older apps.</summary>
public sealed record PushSubscribe(string? Endpoint, PushKeys? Keys, bool? Clock24 = null);

public sealed record PushUnsubscribe(string? Endpoint);

/// <summary>
/// A button on a reminder: the task and the reminder's first time (ms since the epoch). Dismiss and
/// Snooze come from a constant reminder in the browser; Complete and Snooze from the Android app's
/// notifications. <paramref name="Minutes"/>: how long Snooze puts it off (default ten).
/// </summary>
public sealed record ReminderAct(string? TaskId, long First, string? Action, int? Minutes = null);

/// <summary>
/// A reminder the person snoozed (audit B3): it comes again for them at <paramref name="At"/> (ms
/// since the epoch), while the task is still on <paramref name="Occurrence"/>, the date it had when
/// snoozed (null: any). A repeating task completed in the app moves on at once, before the server hears.
/// </summary>
public sealed record SnoozedReminder(string TaskId, long At, string? Occurrence = null, long? First = null);

/// <summary>Web Push (spec: PL-061): the server's key, and this browser's subscription.</summary>
public static class PushEndpoints
{
    /// <summary>The most push subscriptions one person may hold.</summary>
    public const int MaxPerPerson = 30;

    /// <summary>
    /// Whether an address could be a browser's push service: a public one. An address inside the
    /// server's own network, or a bare or local name, is refused here; a name that resolves inside
    /// is refused when connecting (the "push" client).
    /// </summary>
    public static bool MayBePushService(Uri endpoint)
    {
        var host = endpoint.IdnHost.TrimEnd('.');
        if (System.Net.IPAddress.TryParse(endpoint.Host.Trim('[', ']'), out var address)) return Auth.PhotoAddresses.IsPublic(address);
        return host.Contains('.') && !host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
            && !new[] { ".localhost", ".local", ".internal", ".lan", ".home.arpa" }.Any(suffix => host.EndsWith(suffix, StringComparison.OrdinalIgnoreCase));
    }

    public static RouteGroupBuilder MapPush(this RouteGroupBuilder api)
    {
        api.MapGet("/push/key", async (VapidKeys vapid, CancellationToken cancellation) =>
            new PushKey((await vapid.GetAsync(cancellation)).Public))
            .WithSummary("The server's Web Push public key (VAPID), for subscribing a browser");

        api.MapPost("/push/subscriptions", async (PushSubscribe request, ClaimsPrincipal user, IPushStore store, HttpRequest http, CancellationToken cancellation) =>
        {
            if (!Uri.TryCreate(request.Endpoint, UriKind.Absolute, out var endpoint) || endpoint.Scheme != Uri.UriSchemeHttps
                || !MayBePushService(endpoint)
                || string.IsNullOrWhiteSpace(request.Keys?.P256dh) || string.IsNullOrWhiteSpace(request.Keys?.Auth))
            {
                return Results.BadRequest(new { error = "invalid_subscription" });
            }
            // A person's browsers and phones, with room to spare: each one is a request the server
            // makes at every reminder, so they are not without end. One already theirs is replaced.
            var mine = await store.ForUserAsync(user.UserId(), cancellation);
            if (mine.Count >= MaxPerPerson && !mine.Any(each => each.Endpoint == request.Endpoint))
            {
                return Results.BadRequest(new { error = "too_many_subscriptions" });
            }
            // The browser's own languages (PL-148): a push in the person's automatic language follows this device.
            var languages = AcceptLanguage.Join(AcceptLanguage.Tags(http.Headers.AcceptLanguage));
            await store.SaveAsync(new PushSubscription(user.UserId(), request.Endpoint!, request.Keys.P256dh, request.Keys.Auth, languages, request.Clock24), cancellation);
            return Results.NoContent();
        }).Doc("Save this browser's push subscription, as PushSubscription.toJSON() gives it").Refuses(StatusCodes.Status400BadRequest);

        api.MapPost("/push/unsubscribe", async (PushUnsubscribe request, ClaimsPrincipal user, IPushStore store, CancellationToken cancellation) =>
        {
            // Only one's own: an endpoint someone else holds is left alone.
            if (request.Endpoint is { } endpoint
                && (await store.ForUserAsync(user.UserId(), cancellation)).Any(each => each.Endpoint == endpoint))
            {
                await store.RemoveAsync(endpoint, cancellation);
            }
            return Results.NoContent();
        }).Doc("Forget this browser's push subscription (only if it is yours)");

        // Dismiss or Snooze pressed on a constant reminder with the app closed (spec: R-FB-70): its
        // repeats stop for this person; Snooze brings it back for them alone in ten minutes (audit
        // B3: the task is not changed, so nobody else gets it). The task's other reminders come as
        // before. Complete (the Android app's notifications) closes the task and its open subtasks;
        // a repeating task moves to its next date as the app moves it (RepeatingTask), so the app
        // need not open. Complete is also for anyone who may change the task (the Today widget).
        // Complete or Snooze on a reminder of an occurrence already gone does nothing.
        api.MapPost("/reminders/act", async (
            ReminderAct request, ClaimsPrincipal user, SharingState sharing, IPushStore store, SyncService sync,
            IEntityStore entities, ServerClock clock, TimeProvider time, Core.Configuration.ServerSettings settings, CancellationToken cancellation) =>
        {
            var userId = user.UserId();
            var index = sharing.Index;
            var found = (Id: request.TaskId ?? "", Doc: request.TaskId is null ? null : index.LiveDocOf(request.TaskId, "tasks"));
            if (found.Doc is null) return Results.NotFound();
            // Dismiss and snooze are about a person's own reminder. Complete changes the task, so
            // anyone who may change it in the app may: the Android Today widget ticks any task on
            // Today, not only those whose reminders come to them (Dev 1's review of PL-121).
            if (!ServerReminders.Recipients(found.Doc, index).Contains(userId)
                && !(request.Action == "complete" && index.MayEdit(userId, found.Id))) return Results.NotFound();
            if (request.Action is not ("dismiss" or "snooze" or "complete")) return Results.BadRequest(new { error = "unknown_action" });
            // A reminder time, not any number (FromUnixTimeMilliseconds throws outside year 1 to 9999).
            if (request.First is < 0 or > 253_402_300_799_999) return Results.BadRequest(new { error = "invalid_time" });
            var now = time.GetUtcNow();
            // A press that waited (offline on the phone, or a notice left on another screen) for a
            // reminder of an occurrence already gone: a repeating task completed and moved on, or a
            // task put on a later date. A snooze of a snooze of this occurrence is never earlier
            // than its first reminder. A press that names no reminder (first 0: the Today widget's
            // tick) is about the task as it is.
            async Task<bool> OccurrenceGone()
            {
                if (request.First <= 0) return false;
                var zone = await DeviceZones.ZoneForAsync(index, userId, store, settings, cancellation);
                return ServerReminders.OccurrenceStart(found.Doc, zone) is { } start
                    && request.First < (start - TimeSpan.FromMinutes(1)).ToUnixTimeMilliseconds();
            }
            if (request.Action == "complete")
            {
                if ((string?)found.Doc["status"] != "open") return Results.NoContent();
                // Gone: nothing, or it would complete the occurrence after it, a day skipped without
                // a word (Dev 2's review of the web reminder's Complete). Calm, as for a done task:
                // the phone has nothing to show.
                if (await OccurrenceGone()) return Results.NoContent();
                var completedAt = clock.Now();
                var owner = (string?)found.Doc["createdBy"] ?? userId;
                if ((string?)found.Doc["recurrence"] is { Length: > 0 }
                    && await entities.GetAsync(found.Id, cancellation) is { } stored)
                {
                    // Its next date counts from the day it was done, where the person is.
                    var zone = await DeviceZones.ZoneForAsync(index, userId, store, settings, cancellation);
                    var doneOn = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(time.GetUtcNow(), zone).DateTime);
                    var subtasks = Subtasks(index, found.Id).Select(each => each.Doc);
                    if (RepeatingTask.Complete(stored.Doc, subtasks, userId, completedAt, doneOn, Ids.NewUlid(), clock.Next) is { } moved)
                    {
                        await sync.WriteAsServerAsync(owner, [.. moved.Select(each => new IncomingEntity("tasks", each))], cancellation);
                        return Results.NoContent();
                    }
                }
                var closed = new List<IncomingEntity>();
                foreach (var (_, doc) in WithOpenSubtasks(index, found.Id, found.Doc))
                {
                    var fields = new JsonObject { ["status"] = "done", ["completedAt"] = completedAt, ["completedBy"] = userId };
                    // Done is done: a pinned task lets go of the top, as in the app.
                    if (doc["pinnedAt"] is JsonValue) fields["pinnedAt"] = null;
                    closed.Add(new IncomingEntity("tasks", ServerEntities.Changed(doc, clock.Next(), fields)));
                }
                await sync.WriteAsServerAsync(owner, closed, cancellation);
                return Results.NoContent();
            }
            var first = DateTimeOffset.FromUnixTimeMilliseconds(request.First);
            await ReminderSnoozes.StopRepeatsAsync(store, userId, found.Id, first, now, cancellation);
            if (request.Action == "snooze")
            {
                // Gone: no snooze, or it would come on the next occurrence (Dev 2's review of the
                // 0.13.0-rc.2 fix).
                if (await OccurrenceGone()) return Results.NoContent();
                // The reminder pressed, when named: the snooze puts off that one alone, and replaces
                // the person's last snooze of it (0.14.0). The same rules as the task API's route;
                // the repeats were stopped above, for dismiss and snooze alike.
                await ReminderSnoozes.PutOffAsync(store, userId, found.Id, found.Doc,
                    request.First > 0 ? first : null, request.Minutes ?? SnoozeMinutes, now, cancellation);
            }
            return Results.NoContent();
        }).Doc("Press a reminder's button with the app closed: dismiss, snooze (minutes, ten by default) or complete").Refuses(StatusCodes.Status400BadRequest).Missing();

        // The person's snoozes still to come (audit B3), for an open app to fire them itself: only
        // their own, and only on tasks still theirs where the snooze holds (open, a reminder left,
        // the same occurrence). A constant reminder's repeats count.
        api.MapGet("/reminders/snoozes", async (
            ClaimsPrincipal user, SharingState sharing, IPushStore store, TimeProvider time, Core.Configuration.ServerSettings settings,
            CancellationToken cancellation) =>
        {
            var userId = user.UserId();
            var index = sharing.Index;
            var now = time.GetUtcNow();
            var zone = await DeviceZones.ZoneForAsync(index, userId, store, settings, cancellation);
            // Each says the reminder it was pressed on, which the app does not fire then.
            var coming = await ReminderSnoozes.ComingAsync(userId, index, store, zone, now, cancellation);
            return coming
                .OrderBy(each => each.Snooze.At)
                .Select(each => new SnoozedReminder(each.Snooze.TaskId, each.Snooze.At.ToUnixTimeMilliseconds(),
                    ServerReminders.SnoozedOccurrence(each.Task, each.Snooze), each.Snooze.First?.ToUnixTimeMilliseconds()))
                .ToList();
        }).WithSummary("Your snoozed reminders still to come, for an open app to fire itself");

        return api;
    }

    /// <summary>How long Snooze puts a constant reminder off (the app's SNOOZE_MINUTES).</summary>
    public const int SnoozeMinutes = ReminderSnoozes.DefaultMinutes;

    /// <summary>A task's live subtasks at any depth, open or not (a repeating task opens them again).</summary>
    private static IEnumerable<(string Id, JsonObject Doc)> Subtasks(SharingIndex index, string id)
    {
        foreach (var child in index.LiveChildrenOf(id))
        {
            yield return child;
            foreach (var each in Subtasks(index, child.Id)) yield return each;
        }
    }

    /// <summary>A task and its subtasks at any depth that are still open, as completing closes them.</summary>
    private static IEnumerable<(string Id, JsonObject Doc)> WithOpenSubtasks(SharingIndex index, string id, JsonObject doc)
    {
        yield return (id, doc);
        var children = index.LiveChildrenOf(id);
        foreach (var child in children)
        {
            foreach (var each in WithOpenSubtasks(index, child.Id, child.Doc))
            {
                if ((string?)each.Doc["status"] == "open") yield return each;
            }
        }
    }
}
