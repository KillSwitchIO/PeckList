using System.Net;

namespace PeckList.Collector.Tests;

/// <summary>The `healthcheck` command Docker runs (the image has no shell or curl). No database.</summary>
public sealed class HealthCheckTests
{
    [Fact]
    public async Task The_health_check_finds_the_port_and_fails_when_nothing_answers()
    {
        Assert.Equal(8080, CollectorHealthCheck.Port("http://+:8080"));
        Assert.Equal(9000, CollectorHealthCheck.Port("http://+:9000;https://+:9443"));
        Assert.Equal(8080, CollectorHealthCheck.Port(null));
        // A port nothing listens on.
        Assert.Equal(1, await CollectorHealthCheck.RunAsync($"http://+:{FreePort()}", TimeSpan.FromSeconds(2)));
    }

    [Fact]
    public async Task The_health_check_passes_when_the_collector_answers()
    {
        var free = FreePort();
        using var answering = new HttpListener();
        answering.Prefixes.Add($"http://127.0.0.1:{free}/api/private/healthz/");
        answering.Start();
        var served = Task.Run(async () =>
        {
            var context = await answering.GetContextAsync();
            context.Response.StatusCode = 200;
            context.Response.Close();
        }, TestContext.Current.CancellationToken);
        Assert.Equal(0, await CollectorHealthCheck.RunAsync($"http://+:{free}", TimeSpan.FromSeconds(2)));
        await served;
    }

    /// <summary>A port nothing listens on: taken, then let go.</summary>
    private static int FreePort()
    {
        var listener = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }
}
