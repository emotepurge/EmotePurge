using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using Xunit;

namespace EmotePurge.BotAccountRenewer.Tests;

// The hosted service: switched off it logs one line and never ticks (so never starts a browser), but keeps the heartbeat
// fresh; switched on it ticks on its interval and survives a failing tick.
public sealed class BotAccountRenewerWorkerTests : IDisposable
{
    private readonly string _directory = Directory.CreateTempSubdirectory("renewer-worker-").FullName;
    private readonly FakeTimeProvider _time = new();
    private readonly CollectingLogger<BotAccountRenewerWorker> _logger = new();
    private readonly CountingCycle _cycle = new();

    private string Heartbeat => Path.Combine(_directory, "alive");

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    [Fact]
    public async Task SwitchedOff_LogsOneLine_NeverTicks_AndKeepsTheHeartbeat()
    {
        using var worker = Worker(enabled: false);

        await worker.StartAsync(CancellationToken.None);
        await WaitUntilAsync(() => File.Exists(Heartbeat));
        for (var i = 0; i < 5; i++)
        {
            _time.Advance(TimeSpan.FromMinutes(5));
            await Task.Delay(5);
        }

        await worker.StopAsync(CancellationToken.None);

        Assert.Equal(0, _cycle.Calls);
        Assert.Single(_logger.Entries);
        Assert.Contains("switched off", _logger.Entries.Single().Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SwitchedOn_TicksOnItsInterval_AndSurvivesAFailingTick()
    {
        _cycle.FailFirst = true;
        using var worker = Worker(enabled: true);

        await worker.StartAsync(CancellationToken.None);
        await WaitUntilAsync(() => _cycle.Calls == 1);
        for (var minute = 0; minute < 100 && _cycle.Calls < 2; minute++)
        {
            _time.Advance(TimeSpan.FromMinutes(1));
            await Task.Delay(10);
        }

        await WaitUntilAsync(() => _cycle.Calls == 2);
        await worker.StopAsync(CancellationToken.None);

        Assert.Contains(_logger.Entries, e => e.Level == LogLevel.Error && e.Message.Contains("InvalidOperationException", StringComparison.Ordinal));
        Assert.DoesNotContain(_logger.Entries, e => e.Message.Contains("boom", StringComparison.Ordinal));
        Assert.True(File.Exists(Heartbeat));
    }

    [Fact]
    public void Touch_WithoutAPath_DoesNothing()
    {
        BotAccountRenewerWorker.Touch(null);
        BotAccountRenewerWorker.Touch(" ");

        Assert.Empty(Directory.EnumerateFiles(_directory));
    }

    private BotAccountRenewerWorker Worker(bool enabled) => new(
        Options.Create(new BotAccountRenewerOptions { Enabled = enabled, HeartbeatFilePath = Heartbeat, TickIntervalMinutes = 5 }),
        _cycle,
        _time,
        _logger);

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        for (var i = 0; i < 500 && !condition(); i++)
        {
            await Task.Delay(10);
        }

        Assert.True(condition());
    }

    private sealed class CountingCycle : IBotAccountRenewalCycle
    {
        private int _calls;

        public bool FailFirst { get; set; }

        public int Calls => Volatile.Read(ref _calls);

        public Task RunOnceAsync(CancellationToken cancellationToken = default)
        {
            if (Interlocked.Increment(ref _calls) == 1 && FailFirst)
            {
                throw new InvalidOperationException("boom");
            }

            return Task.CompletedTask;
        }
    }
}
