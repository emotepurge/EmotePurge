using EmotePurge.Core.Entities;
using EmotePurge.Core.Services;
using Microsoft.Extensions.Logging;

namespace EmotePurge.BotAccountRenewer;

/// <summary>One tick of the renewer (plan #487 2.13, spec 18.4). The worker calls it every few minutes, never twice at once.</summary>
public interface IBotAccountRenewalCycle
{
    Task RunOnceAsync(CancellationToken cancellationToken = default);
}

/// <summary>
/// The tick: incoming file (only here) → read and check the active file → <c>tick</c> with session state and expiry →
/// 204 sleep; 404, 401 or no answer one throttled log line, sleep (the alarm arises at the API as "silent"); 200 with a
/// run → remember the file's hash → driver (90 s) → the checks of spec 18.4 → with a valid JWT write the cookies back
/// (unchanged file, no incoming file) → <c>runs/{runId}</c> with JWT or code and, separately, the session state, at most
/// three attempts within the lease; 409 means stale: the JWT is dropped with one log line.
/// <para>
/// The JWT lives only in this method's locals and in its one report (R14). Log lines carry codes, states and host plus
/// path at most: never a cookie, the JWT, the secret or an address with its query.
/// </para>
/// </summary>
public sealed partial class BotAccountRenewalCycle : IBotAccountRenewalCycle
{
    /// <summary>Attempts of <c>runs/{runId}</c> within the lease (plan 2.13).</summary>
    public const int MaxReportAttempts = 3;

    /// <summary>The login run's budget (spec 18.4).</summary>
    public static readonly TimeSpan LoginBudget = TimeSpan.FromSeconds(90);

    /// <summary>The API's lease of a claimed run (spec 18.4); a result after it is without effect.</summary>
    public static readonly TimeSpan Lease = TimeSpan.FromMinutes(5);

    /// <summary>A repeated log line about the API's answer comes at most this often (plan 2.13: "gedrosselt").</summary>
    public static readonly TimeSpan LogThrottle = TimeSpan.FromHours(1);

    // 7TV issues 30-day tokens (G0b); the API checks the same window (spec 18.4).
    private static readonly TimeSpan MinimumLifetime = TimeSpan.FromDays(29);
    private static readonly TimeSpan MaximumLifetime = TimeSpan.FromDays(31);

    private readonly IBotAccountCookieStore _store;
    private readonly IBotAccountRenewalApiClient _api;
    private readonly ITwitchSessionLoginDriver _driver;
    private readonly ISevenTvUsersMeClient _sevenTv;
    private readonly TimeProvider _time;
    private readonly ILogger<BotAccountRenewalCycle> _logger;
    private readonly RenewalCycleTimings _timings;
    private readonly Dictionary<string, (string Detail, DateTimeOffset At)> _throttled = new(StringComparer.Ordinal);

    public BotAccountRenewalCycle(
        IBotAccountCookieStore store,
        IBotAccountRenewalApiClient api,
        ITwitchSessionLoginDriver driver,
        ISevenTvUsersMeClient sevenTv,
        TimeProvider time,
        ILogger<BotAccountRenewalCycle> logger)
        : this(store, api, driver, sevenTv, time, logger, RenewalCycleTimings.Default)
    {
    }

    internal BotAccountRenewalCycle(
        IBotAccountCookieStore store,
        IBotAccountRenewalApiClient api,
        ITwitchSessionLoginDriver driver,
        ISevenTvUsersMeClient sevenTv,
        TimeProvider time,
        ILogger<BotAccountRenewalCycle> logger,
        RenewalCycleTimings timings)
    {
        _store = store;
        _api = api;
        _driver = driver;
        _sevenTv = sevenTv;
        _time = time;
        _logger = logger;
        _timings = timings;
    }

    public async Task RunOnceAsync(CancellationToken cancellationToken = default)
    {
        await AdoptIncomingAsync(cancellationToken);

        var session = await _store.ReadAsync(cancellationToken);
        if (session.State != TwitchSessionFileState.Valid)
        {
            LogThrottled("session", $"{session.State}/{session.Problem}", () =>
                LogSessionNotValid(session.SessionState, session.Problem?.ToString() ?? "none"));
        }
        else
        {
            _throttled.Remove("session");
        }

        var tick = await _api.TickAsync(session.SessionState, session.SessionExpiresAtUtc, cancellationToken);
        if (tick.Answer != BotAccountApiAnswer.Run)
        {
            NoteTickAnswer(tick.Answer);
            return;
        }

        _throttled.Remove("tick");
        var leaseEnd = _time.GetUtcNow() + Lease - _timings.LeaseMargin;
        var runId = tick.RunId!.Value;
        if (session.State != TwitchSessionFileState.Valid)
        {
            // The API claims only for a reported valid session; should it still, the run is left to its lease.
            LogRunWithoutSession(runId);
            return;
        }

        LogRunStarted(runId);
        var login = await LoginWithinBudgetAsync(session.File!.Cookies, cancellationToken);
        var errorCode = login.ErrorCode;
        string? token = null;
        var sessionState = session.SessionState;
        var sessionExpiresAtUtc = session.SessionExpiresAtUtc;
        if (login.Token is { } candidate)
        {
            errorCode = await CheckTokenAsync(candidate, tick.BotSevenTvUserId!, cancellationToken);
            if (errorCode is null)
            {
                var merge = TwitchSessionCookieSet.MergeAfterRun(session.File, login.CookiesAfterRun, _time.GetUtcNow().UtcDateTime);
                await WriteBackAsync(session, merge, cancellationToken);
                token = candidate;
                sessionState = merge.State == TwitchSessionFileState.Lost ? TwitchSessionStates.Lost : TwitchSessionStates.Valid;
                sessionExpiresAtUtc = merge.File.SessionExpiresAtUtc;
            }
        }

        await ReportAsync(runId, token, errorCode, sessionState, sessionExpiresAtUtc, leaseEnd, cancellationToken);
    }

    // The checks of spec 18.4 at the renewer: form, a lifetime of 29 to 31 days, sub = the run's bot id, and users.me with
    // the new token naming the same id. Null when all hold, else the code to report.
    private async Task<string?> CheckTokenAsync(string token, string botSevenTvUserId, CancellationToken cancellationToken)
    {
        if (BotAccountJwt.TryReadClaims(token) is not { } claims)
        {
            LogTokenRejected("form");
            return BotAccountRenewalCodes.CallbackWithoutToken;
        }

        var lifetime = claims.ExpiresAtUtc - claims.IssuedAtUtc;
        if (lifetime < MinimumLifetime || lifetime > MaximumLifetime || claims.ExpiresAtUtc <= _time.GetUtcNow().UtcDateTime)
        {
            LogTokenRejected("lifetime");
            return BotAccountRenewalCodes.CallbackWithoutToken;
        }

        if (!string.Equals(claims.Subject, botSevenTvUserId, StringComparison.Ordinal))
        {
            LogTokenRejected("subject");
            return BotAccountRenewalCodes.IdentityMismatch;
        }

        var me = await _sevenTv.ReadMeAsync(token, cancellationToken);
        switch (me.Outcome)
        {
            case SevenTvUsersMeOutcome.Ok when string.Equals(me.UserId, botSevenTvUserId, StringComparison.Ordinal):
                return null;
            case SevenTvUsersMeOutcome.Ok:
                LogTokenRejected("users.me names another account");
                return BotAccountRenewalCodes.IdentityMismatch;
            case SevenTvUsersMeOutcome.Refused:
                LogTokenRejected("users.me refused");
                return BotAccountRenewalCodes.CallbackWithoutToken;
            default:
                LogTokenRejected("users.me unavailable");
                return BotAccountRenewalCodes.Unavailable;
        }
    }

    // The driver keeps its own budget; this guard ends the wait for a driver that does not (budget plus a grace for its
    // teardown) and reports navigation_timeout. A driver that throws is "unavailable" (a crashed or memory-killed
    // browser, a failed launch); the service lives on.
    private async Task<TwitchSessionLoginResult> LoginWithinBudgetAsync(IReadOnlyList<TwitchSessionCookie> cookies, CancellationToken cancellationToken)
    {
        using var driverCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        using var guardCancellation = new CancellationTokenSource();
        var login = _driver.LoginAsync(cookies, _timings.LoginBudget, driverCancellation.Token);
        var guard = Task.Delay(_timings.LoginBudget + _timings.DriverGrace, _time, guardCancellation.Token);
        var first = await Task.WhenAny(login, guard);
        await guardCancellation.CancelAsync();
        if (first != login)
        {
            await driverCancellation.CancelAsync();
            _ = login.ContinueWith(t => _ = t.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
            LogDriverOverran();
            return TwitchSessionLoginResult.Failed(BotAccountRenewalCodes.NavigationTimeout);
        }

        try
        {
            var result = await login;
            if (result.Token is null && !BotAccountRenewalCodes.ReportableByRenewer.Contains(result.ErrorCode ?? string.Empty))
            {
                return TwitchSessionLoginResult.Failed(BotAccountRenewalCodes.UnexpectedPage);
            }

            return result;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            LogDriverFailed(ex.GetType().Name);
            return TwitchSessionLoginResult.Failed(BotAccountRenewalCodes.Unavailable);
        }
    }

    private async Task WriteBackAsync(BotAccountCookieSnapshot runStart, TwitchSessionMerge merge, CancellationToken cancellationToken)
    {
        try
        {
            var outcome = await _store.WriteBackAsync(runStart, merge.File, cancellationToken);
            LogWriteBack(outcome.ToString(), merge.State.ToString());
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // The token is still good and still reported; the file stays as it was.
            LogWriteBackFailed(ex.GetType().Name);
        }
    }

    private async Task ReportAsync(
        Guid runId, string? token, string? errorCode, string sessionState, DateTime? sessionExpiresAtUtc, DateTimeOffset leaseEnd,
        CancellationToken cancellationToken)
    {
        var outcome = token is null ? errorCode! : "token";
        for (var attempt = 1; attempt <= MaxReportAttempts; attempt++)
        {
            if (_time.GetUtcNow() >= leaseEnd)
            {
                LogLeaseOver(runId, outcome);
                return;
            }

            var answer = await _api.ReportRunAsync(runId, token, errorCode, sessionState, sessionExpiresAtUtc, cancellationToken);
            switch (answer)
            {
                case BotAccountApiAnswer.NoContent:
                    LogReported(runId, outcome, sessionState, attempt);
                    return;
                case BotAccountApiAnswer.Conflict:
                    LogStale(runId);
                    return;
                case BotAccountApiAnswer.Unavailable:
                    if (attempt < MaxReportAttempts)
                    {
                        var delay = _timings.ReportRetryDelay;
                        var left = leaseEnd - _time.GetUtcNow();
                        await Task.Delay(delay < left ? delay : left > TimeSpan.Zero ? left : TimeSpan.Zero, _time, cancellationToken);
                    }

                    continue;
                default:
                    LogReportRefused(runId, answer.ToString());
                    return;
            }
        }

        LogNotDelivered(runId, MaxReportAttempts);
    }

    private async Task AdoptIncomingAsync(CancellationToken cancellationToken)
    {
        var incoming = await _store.AdoptIncomingAsync(cancellationToken);
        switch (incoming.Outcome)
        {
            case BotAccountIncomingOutcome.Adopted:
                LogIncomingAdopted();
                break;
            case BotAccountIncomingOutcome.Rejected:
                LogIncomingRejected(incoming.Problem?.ToString() ?? "unknown");
                break;
            case BotAccountIncomingOutcome.RejectFailed:
                LogThrottled("incoming", incoming.Problem?.ToString() ?? "unknown", () => LogIncomingRejectFailed(incoming.Problem?.ToString() ?? "unknown"));
                break;
        }
    }

    private void NoteTickAnswer(BotAccountApiAnswer answer)
    {
        if (answer == BotAccountApiAnswer.NoContent)
        {
            _throttled.Remove("tick");
            return;
        }

        LogThrottled("tick", answer.ToString(), () => LogTickAnswer(answer.ToString()));
    }

    // Logs when the detail changed or the last line is older than the throttle.
    private void LogThrottled(string key, string detail, Action log)
    {
        var now = _time.GetUtcNow();
        if (_throttled.TryGetValue(key, out var last) && last.Detail == detail && now - last.At < LogThrottle)
        {
            return;
        }

        _throttled[key] = (detail, now);
        log();
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Incoming session file adopted as the active one.")]
    private partial void LogIncomingAdopted();

    [LoggerMessage(Level = LogLevel.Warning, Message = "Incoming session file rejected ({Problem}): moved to incoming.rejected; the active file is unchanged.")]
    private partial void LogIncomingRejected(string problem);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Incoming session file is invalid ({Problem}) and cannot be moved to incoming.rejected: left in place, the active file is unchanged; fix or remove incoming.json.")]
    private partial void LogIncomingRejectFailed(string problem);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Session file is {SessionState} ({Problem}): no run until a valid file arrives in incoming.json.")]
    private partial void LogSessionNotValid(string sessionState, string problem);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Renewal tick answered {Answer}: no run, no browser; next tick as scheduled.")]
    private partial void LogTickAnswer(string answer);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Renewal run {RunId} claimed without a valid session file: no browser; the API closes it after the lease.")]
    private partial void LogRunWithoutSession(Guid runId);

    [LoggerMessage(Level = LogLevel.Information, Message = "Renewal run {RunId} started.")]
    private partial void LogRunStarted(Guid runId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Renewal token rejected at the renewer: {Check}.")]
    private partial void LogTokenRejected(string check);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Login driver did not end within its budget: reported navigation_timeout.")]
    private partial void LogDriverOverran();

    [LoggerMessage(Level = LogLevel.Error, Message = "Login driver failed ({ExceptionType}): reported unavailable.")]
    private partial void LogDriverFailed(string exceptionType);

    [LoggerMessage(Level = LogLevel.Information, Message = "Session file after the run: {Outcome} (session {MergeState}).")]
    private partial void LogWriteBack(string outcome, string mergeState);

    [LoggerMessage(Level = LogLevel.Error, Message = "Session file could not be written back ({ExceptionType}); the token is reported anyway.")]
    private partial void LogWriteBackFailed(string exceptionType);

    [LoggerMessage(Level = LogLevel.Information, Message = "Renewal run {RunId} reported: {Outcome}, session {SessionState} (attempt {Attempt}).")]
    private partial void LogReported(Guid runId, string outcome, string sessionState, int attempt);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Renewal run {RunId} is stale at the API (409): the token is dropped.")]
    private partial void LogStale(Guid runId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Renewal run {RunId} result refused by the API ({Answer}): not retried.")]
    private partial void LogReportRefused(Guid runId, string answer);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Renewal run {RunId} lease is over before {Outcome} could be reported: dropped; the API books run_interrupted.")]
    private partial void LogLeaseOver(Guid runId, string outcome);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Renewal run {RunId} result not delivered after {Attempts} attempts: the API books run_interrupted after the lease.")]
    private partial void LogNotDelivered(Guid runId, int attempts);
}

/// <summary>The cycle's waits; <see cref="Default"/> in production, shorter ones in tests.</summary>
/// <param name="LoginBudget">The driver's budget (90 s).</param>
/// <param name="DriverGrace">How long past its budget a driver is waited for before the run counts as timed out.</param>
/// <param name="LeaseMargin">Reports stop this long before the lease ends, so none arrives after it.</param>
/// <param name="ReportRetryDelay">The pause between two report attempts.</param>
internal sealed record RenewalCycleTimings(TimeSpan LoginBudget, TimeSpan DriverGrace, TimeSpan LeaseMargin, TimeSpan ReportRetryDelay)
{
    public static RenewalCycleTimings Default { get; } = new(
        BotAccountRenewalCycle.LoginBudget, TimeSpan.FromSeconds(20), TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(10));
}
