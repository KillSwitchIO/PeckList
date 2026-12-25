using Microsoft.Extensions.Logging.Abstractions;

namespace PeckList.Server.Tests;

/// <summary>
/// A periodic job outlives its own failures (audit 2026-12-24). An unhandled exception in a
/// background service stops the whole host, so a run that ends in a cancellation nobody asked for
/// (HttpClient's timeout is one) must be a failed run like any other, not the end of the server.
/// </summary>
public sealed class PeriodicServiceTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private sealed class Job(Func<int, CancellationToken, Task> run)
        : PeriodicService("A test job", TimeSpan.Zero, TimeSpan.FromMilliseconds(5), TimeProvider.System, NullLogger.Instance)
    {
        private int runs;

        public int Runs => Volatile.Read(ref runs);

        protected override Task RunAsync(CancellationToken stopping) => run(Interlocked.Increment(ref runs), stopping);
    }

    [Fact]
    public async Task A_run_that_times_out_is_a_failed_run_and_the_next_one_still_comes()
    {
        var third = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var job = new Job((run, _) =>
        {
            if (run == 1) throw new TaskCanceledException("The request was canceled due to the configured HttpClient.Timeout of 20 seconds elapsing.", new TimeoutException());
            if (run == 2) throw new OperationCanceledException("a token of the job's own");
            third.TrySetResult();
            return Task.CompletedTask;
        });

        await job.StartAsync(Token);
        await third.Task.WaitAsync(TimeSpan.FromSeconds(10), Token);
        Assert.False(job.ExecuteTask!.IsCompleted);
        await job.StopAsync(Token);
    }

    [Fact]
    public async Task Stopping_the_server_ends_a_run_in_flight_without_another()
    {
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var job = new Job(async (_, stopping) =>
        {
            started.TrySetResult();
            await Task.Delay(Timeout.Infinite, stopping);
        });

        await job.StartAsync(Token);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(10), Token);
        await job.StopAsync(Token);
        // Ended, as stopped and not as failed (a failure here is what takes the host down).
        Assert.True(job.ExecuteTask!.IsCompleted);
        Assert.False(job.ExecuteTask.IsFaulted);
        Assert.Equal(1, job.Runs);
    }
}
