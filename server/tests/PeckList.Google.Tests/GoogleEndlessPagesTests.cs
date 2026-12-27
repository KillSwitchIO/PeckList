using System.Net;
using System.Text;
using PeckList.Calendars.Testing;
using PeckList.Core.Calendars;

namespace PeckList.Google.Tests;

/// <summary>A listing whose pages never end (a broken or hostile answer) stops; it does not run for good.</summary>
public sealed class GoogleEndlessPagesTests
{
    /// <summary>Answers every listing with one more page to come.</summary>
    private sealed class Endless : HttpMessageHandler
    {
        public int Pages;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref Pages);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("""{"items":[],"nextPageToken":"more"}""", Encoding.UTF8, "application/json"),
            });
        }
    }

    private static (GoogleCalendarProvider Provider, CalendarConnection Connection, Endless Google) Rig()
    {
        var google = new Endless();
        var known = new GoogleRig.Clients();
        known.Add(new GoogleClient(GoogleRig.ClientId, GoogleRig.ClientSecret, Relay: false));
        var provider = new GoogleCalendarProvider(new HttpClient(google), known, TimeProvider.System,
            new GoogleAddresses(FakeGoogle.Api, FakeGoogle.TokenUrl, FakeGoogle.RevokeUrl, FakeGoogle.AuthorizeUrl));
        var token = new GoogleToken("refresh", "access", DateTimeOffset.UtcNow.AddHours(1), GoogleRig.ClientId, FakeGoogle.AllScopes);
        return (provider, new CalendarConnection(GoogleCalendarProvider.ServerUrl, null, token.Write()), google);
    }

    /// <summary>The test's own end, so the unbounded loop fails here instead of hanging the run.</summary>
    private static CancellationToken Soon()
    {
        var source = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        source.CancelAfter(TimeSpan.FromSeconds(20));
        return source.Token;
    }

    [Fact]
    public async Task A_calendar_list_that_never_ends_is_given_up_as_unavailable()
    {
        var (provider, connection, google) = Rig();

        var problem = await Assert.ThrowsAsync<CalendarProblem>(() => provider.CalendarsAsync(connection, Soon()));

        Assert.Equal((CalendarProblemKind.Unavailable, "calendar_unavailable"), (problem.Kind, problem.Code));
        Assert.Equal(GoogleCalendarProvider.MaxCalendarPages, google.Pages);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("token-1")]
    public async Task An_event_listing_that_never_ends_is_given_up_as_unavailable(string? syncToken)
    {
        var (provider, connection, google) = Rig();

        var problem = await Assert.ThrowsAsync<CalendarProblem>(() => provider.ChangesAsync(connection, "work", syncToken, Soon()));

        Assert.Equal((CalendarProblemKind.Unavailable, "calendar_unavailable"), (problem.Kind, problem.Code));
        Assert.Equal(GoogleCalendarProvider.MaxEventPages, google.Pages);
    }
}
