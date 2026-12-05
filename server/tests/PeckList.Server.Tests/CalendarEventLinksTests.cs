using PeckList.Server.Calendars;

namespace PeckList.Server.Tests;

/// <summary>The Sync Manager's "Open in Google Calendar" only ever goes to Google Calendar's own pages over https.</summary>
public sealed class CalendarEventLinksTests
{
    [Theory]
    [InlineData("https://www.google.com/calendar/event?eid=abc123")]
    [InlineData("https://calendar.google.com/calendar/event?eid=abc123")]
    [InlineData("https://calendar.google.com/calendar/r/eventedit/abc")]
    public void Google_Calendar_pages_pass(string link) => Assert.Equal(link, CalendarEventLinks.Checked(link));

    [Theory]
    [InlineData("http://www.google.com/calendar/event?eid=abc")]
    [InlineData("javascript:alert(1)")]
    [InlineData("https://www.google.com/url?q=https://example.com")]
    [InlineData("https://www.google.com.example.com/calendar/event")]
    [InlineData("https://calendar.google.com.example.com/calendar/event")]
    [InlineData("https://example.com/calendar/event?eid=abc")]
    [InlineData("https://someone@calendar.google.com/calendar/event")]
    [InlineData("https://calendar.google.com:8443/calendar/event")]
    [InlineData("https://www.google.com/calendarx/event")]
    [InlineData("//calendar.google.com/calendar/event")]
    [InlineData("/calendar/event")]
    [InlineData("data:text/html,<p>hi</p>")]
    public void Anything_else_is_dropped(string link) => Assert.Null(CalendarEventLinks.Checked(link));

    [Fact]
    public void The_link_comes_from_Googles_own_htmlLink_and_bad_json_has_none()
    {
        Assert.Equal("https://www.google.com/calendar/event?eid=x",
            CalendarEventLinks.GoogleUrl("""{"id":"x","htmlLink":"https://www.google.com/calendar/event?eid=x"}"""));
        Assert.Null(CalendarEventLinks.GoogleUrl("""{"id":"x","htmlLink":"https://evil.example/calendar"}"""));
        Assert.Null(CalendarEventLinks.GoogleUrl("""{"id":"x","htmlLink":5}"""));
        Assert.Null(CalendarEventLinks.GoogleUrl("""{"id":"x"}"""));
        Assert.Null(CalendarEventLinks.GoogleUrl("BEGIN:VCALENDAR"));
        Assert.Null(CalendarEventLinks.GoogleUrl(null));
    }
}
