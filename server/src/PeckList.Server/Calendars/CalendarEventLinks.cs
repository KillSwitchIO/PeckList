using System.Text.Json;
using System.Text.Json.Nodes;

namespace PeckList.Server.Calendars;

/// <summary>
/// Where the Sync Manager's "Open in Google Calendar" goes: the event's own page, from the
/// <c>htmlLink</c> Google sends with every event (kept in <c>RemoteEvent.Raw</c>). Only an https
/// address on Google Calendar's own hosts passes, so a calendar can't send the person anywhere else
/// with it. CalDAV events have no such page.
/// </summary>
public static class CalendarEventLinks
{
    /// <summary>The event's page on Google Calendar, or null when it has none that passes.</summary>
    public static string? GoogleUrl(string? raw)
    {
        if (string.IsNullOrEmpty(raw)) return null;
        JsonNode? node;
        try
        {
            node = JsonNode.Parse(raw);
        }
        catch (JsonException)
        {
            return null;
        }
        return node is JsonObject json && json["htmlLink"] is JsonValue value && value.TryGetValue<string>(out var link) ? Checked(link) : null;
    }

    /// <summary>The address as given, when it is https on Google Calendar with no user, port or fragment tricks; else null.</summary>
    public static string? Checked(string link)
    {
        if (link.Length > 2048 || !Uri.TryCreate(link, UriKind.Absolute, out var uri)) return null;
        if (uri.Scheme != Uri.UriSchemeHttps || !uri.IsDefaultPort || uri.UserInfo.Length > 0) return null;
        var calendarPath = uri.AbsolutePath == "/calendar" || uri.AbsolutePath.StartsWith("/calendar/", StringComparison.Ordinal);
        var allowed = uri.IdnHost switch
        {
            "calendar.google.com" => true,
            "www.google.com" => calendarPath,
            _ => false,
        };
        return allowed ? uri.AbsoluteUri : null;
    }
}
