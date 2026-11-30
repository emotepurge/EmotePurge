using System.Collections.Concurrent;
using EmotePurge.Core.Services;
using Microsoft.Extensions.Logging;

namespace EmotePurge.BotAccountRenewer.Tests;

// The fake API of the machine route: scripted tick answers, recorded reports in order.
internal sealed class FakeRenewalApi : IBotAccountRenewalApiClient
{
    public Queue<BotAccountApiTick> Ticks { get; } = new();

    public Queue<BotAccountApiAnswer> ReportAnswers { get; } = new();

    public List<(string State, DateTime? Expiry)> TickCalls { get; } = [];

    public List<RecordedReport> Reports { get; } = [];

    public Action<RecordedReport>? OnReport { get; set; }

    public Task<BotAccountApiTick> TickAsync(string sessionState, DateTime? sessionExpiresAtUtc, CancellationToken cancellationToken = default)
    {
        TickCalls.Add((sessionState, sessionExpiresAtUtc));
        return Task.FromResult(Ticks.Count > 0 ? Ticks.Dequeue() : new BotAccountApiTick(BotAccountApiAnswer.NoContent));
    }

    public Task<BotAccountApiAnswer> ReportRunAsync(
        Guid runId, string? token, string? errorCode, string sessionState, DateTime? sessionExpiresAtUtc,
        CancellationToken cancellationToken = default)
    {
        var report = new RecordedReport(runId, token, errorCode, sessionState, sessionExpiresAtUtc);
        Reports.Add(report);
        OnReport?.Invoke(report);
        return Task.FromResult(ReportAnswers.Count > 0 ? ReportAnswers.Dequeue() : BotAccountApiAnswer.NoContent);
    }
}

internal sealed record RecordedReport(Guid RunId, string? Token, string? ErrorCode, string SessionState, DateTime? SessionExpiresAtUtc);

// The fake driver: returns a scripted result, may run an action during the "run", may hang or throw.
internal sealed class FakeLoginDriver : ITwitchSessionLoginDriver
{
    public Func<TwitchSessionLoginResult> Result { get; set; } = () => TwitchSessionLoginResult.Failed(BotAccountRenewalCodes.NavigationTimeout);

    public Action? DuringRun { get; set; }

    public bool Hang { get; set; }

    public Exception? Throw { get; set; }

    public int Calls { get; private set; }

    public IReadOnlyList<TwitchSessionCookie>? LastCookies { get; private set; }

    public TimeSpan? LastBudget { get; private set; }

    public async Task<TwitchSessionLoginResult> LoginAsync(IReadOnlyList<TwitchSessionCookie> cookies, TimeSpan budget, CancellationToken cancellationToken = default)
    {
        Calls++;
        LastCookies = cookies;
        LastBudget = budget;
        DuringRun?.Invoke();
        if (Throw is not null)
        {
            throw Throw;
        }

        if (Hang)
        {
            // Ignores its cancellation on purpose: the cycle's own guard must end the wait.
            await Task.Delay(Timeout.Infinite, CancellationToken.None);
        }

        return Result();
    }
}

internal sealed class FakeUsersMe : ISevenTvUsersMeClient
{
    public SevenTvUsersMeResult Result { get; set; } = new(SevenTvUsersMeOutcome.Ok, RenewalCycleTests.BotId);

    public int Calls { get; private set; }

    public Task<SevenTvUsersMeResult> ReadMeAsync(string token, CancellationToken cancellationToken = default)
    {
        Calls++;
        return Task.FromResult(Result);
    }
}

// Collects formatted log lines (with their exception, if any) for assertions on content and count.
internal sealed class CollectingLogger<T> : ILogger<T>
{
    public ConcurrentQueue<(LogLevel Level, string Message)> Entries { get; } = new();

    public IDisposable? BeginScope<TState>(TState state)
        where TState : notnull => null;

    public bool IsEnabled(LogLevel logLevel) => true;

    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
        Entries.Enqueue((logLevel, formatter(state, exception) + (exception is null ? string.Empty : " " + exception)));
}
