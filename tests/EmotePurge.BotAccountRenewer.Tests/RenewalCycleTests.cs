using EmotePurge.Core.Services;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using Xunit;
using static EmotePurge.BotAccountRenewer.Tests.SessionCookieFixtures;

namespace EmotePurge.BotAccountRenewer.Tests;

// One tick with a fake driver and a fake API against a real cookie store in a temporary directory (plan #487 2.13, spec
// 18.4; AK112, AK113, AK115 renewer part).
public sealed class RenewalCycleTests : IDisposable
{
    public const string BotId = "01BOTPLACEHOLDER0000000000";

    private static readonly Guid RunId = Guid.Parse("0f8e3d4c-0000-4000-8000-000000000001");

    private readonly string _directory = Directory.CreateTempSubdirectory("renewer-cycle-").FullName;
    private readonly FakeTimeProvider _time = new(new DateTimeOffset(Now));
    private readonly FakeRenewalApi _api = new();
    private readonly FakeLoginDriver _driver = new();
    private readonly FakeUsersMe _usersMe = new();
    private readonly CollectingLogger<BotAccountRenewalCycle> _logger = new();
    private readonly FileBotAccountCookieStore _store;
    private readonly BotAccountRenewalCycle _cycle;

    public RenewalCycleTests()
    {
        _store = new FileBotAccountCookieStore(Options.Create(new BotAccountRenewerOptions { DataDirectory = _directory }), _time);
        _cycle = new BotAccountRenewalCycle(
            _store, _api, _driver, _usersMe, _time, _logger,
            new RenewalCycleTimings(BotAccountRenewalCycle.LoginBudget, TimeSpan.FromSeconds(20), TimeSpan.FromSeconds(30), TimeSpan.Zero));
    }

    private string Active => Path.Combine(_directory, FileBotAccountCookieStore.ActiveFileName);

    private string Incoming => Path.Combine(_directory, FileBotAccountCookieStore.IncomingFileName);

    private static string GoodToken => Jwt(BotId, Now.AddMinutes(-1), TimeSpan.FromDays(30));

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    [Fact]
    public async Task Success_WritesTheCookiesBack_BeforeReportingTheTokenWithTheSessionState()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _driver.Result = () => TwitchSessionLoginResult.Succeeded(GoodToken, [Persistent(value: "rotated"), Other("auth-token")]);
        string? fileAtReport = null;
        _api.OnReport = _ => fileAtReport = File.ReadAllText(Active);

        await _cycle.RunOnceAsync();

        var report = Assert.Single(_api.Reports);
        Assert.Equal((RunId, GoodToken, (string?)null, "valid", (DateTime?)PersistentExpiry), (report.RunId, report.Token, report.ErrorCode, report.SessionState, report.SessionExpiresAtUtc));
        Assert.Contains("rotated", fileAtReport, StringComparison.Ordinal);
        Assert.Equal(("valid", (DateTime?)PersistentExpiry), Assert.Single(_api.TickCalls));
        Assert.Equal(BotAccountRenewalCycle.LoginBudget, _driver.LastBudget);
        Assert.Equal(PersistentValue, Assert.Single(_driver.LastCookies!).Value);
        Assert.Equal(1, _usersMe.Calls);
    }

    [Theory]
    [InlineData(BotAccountApiAnswer.NoContent)]
    [InlineData(BotAccountApiAnswer.NotFound)]
    [InlineData(BotAccountApiAnswer.Unauthorized)]
    [InlineData(BotAccountApiAnswer.Unavailable)]
    public async Task NoRun_StartsNoBrowser(BotAccountApiAnswer answer)
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(new BotAccountApiTick(answer));

        await _cycle.RunOnceAsync();

        Assert.Equal(0, _driver.Calls);
        Assert.Empty(_api.Reports);
    }

    [Theory]
    [InlineData(BotAccountApiAnswer.NotFound)]
    [InlineData(BotAccountApiAnswer.Unauthorized)]
    public async Task NotFoundOrUnauthorized_LogsOneThrottledLine(BotAccountApiAnswer answer)
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        for (var i = 0; i < 3; i++)
        {
            _api.Ticks.Enqueue(new BotAccountApiTick(answer));
            await _cycle.RunOnceAsync();
            _time.Advance(TimeSpan.FromMinutes(5));
        }

        Assert.Single(Warnings(answer.ToString()));

        _time.Advance(BotAccountRenewalCycle.LogThrottle);
        _api.Ticks.Enqueue(new BotAccountApiTick(answer));
        await _cycle.RunOnceAsync();
        Assert.Equal(2, Warnings(answer.ToString()).Count);
    }

    [Fact]
    public async Task MalformedFile_TicksMalformed_AndStartsNoBrowser_EvenIfARunCame()
    {
        await File.WriteAllTextAsync(Active, "[]");
        _api.Ticks.Enqueue(Run());

        await _cycle.RunOnceAsync();

        Assert.Equal(("malformed", (DateTime?)null), Assert.Single(_api.TickCalls));
        Assert.Equal(0, _driver.Calls);
        Assert.Empty(_api.Reports);
    }

    [Fact]
    public async Task NoFile_TicksMalformed()
    {
        await _cycle.RunOnceAsync();

        Assert.Equal(("malformed", (DateTime?)null), Assert.Single(_api.TickCalls));
        Assert.Contains(_logger.Entries, e => e.Message.Contains("Missing", StringComparison.Ordinal));
    }

    [Fact]
    public async Task DriverError_IsReported_AndTheFileStaysUnchanged()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        var before = await File.ReadAllBytesAsync(Active);
        _api.Ticks.Enqueue(Run());
        _driver.Result = () => TwitchSessionLoginResult.Failed(BotAccountRenewalCodes.TwitchLoginRequired);

        await _cycle.RunOnceAsync();

        var report = Assert.Single(_api.Reports);
        Assert.Equal((null, BotAccountRenewalCodes.TwitchLoginRequired, "valid", (DateTime?)PersistentExpiry), (report.Token, report.ErrorCode, report.SessionState, report.SessionExpiresAtUtc));
        Assert.Equal(before, await File.ReadAllBytesAsync(Active));
        Assert.Equal(0, _usersMe.Calls);
    }

    [Fact]
    public async Task DriverCodeOutsideTheReportableSet_IsUnexpectedPage()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _driver.Result = () => TwitchSessionLoginResult.Failed(BotAccountRenewalCodes.KeyMismatch);

        await _cycle.RunOnceAsync();

        Assert.Equal(BotAccountRenewalCodes.UnexpectedPage, Assert.Single(_api.Reports).ErrorCode);
    }

    [Fact]
    public async Task DriverThrows_LikeAMemoryKilledBrowser_IsUnavailable_AndTheCycleLives()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _driver.Throw = new InvalidOperationException("Target page, context or browser has been closed");

        await _cycle.RunOnceAsync();

        Assert.Equal(BotAccountRenewalCodes.Unavailable, Assert.Single(_api.Reports).ErrorCode);
        Assert.Contains(_logger.Entries, e => e.Level == LogLevel.Error && e.Message.Contains("InvalidOperationException", StringComparison.Ordinal));
    }

    [Fact]
    public async Task DriverHangs_IsEndedAfterItsBudget_AsNavigationTimeout()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _driver.Hang = true;

        var tick = _cycle.RunOnceAsync();
        while (!tick.IsCompleted && _time.GetUtcNow() < new DateTimeOffset(Now) + TimeSpan.FromMinutes(3))
        {
            await Task.Delay(10);
            _time.Advance(TimeSpan.FromSeconds(5));
        }

        await tick.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal(BotAccountRenewalCodes.NavigationTimeout, Assert.Single(_api.Reports).ErrorCode);
        Assert.True(_time.GetUtcNow() - new DateTimeOffset(Now) >= BotAccountRenewalCycle.LoginBudget, "not before the budget");
        Assert.Contains(_logger.Entries, e => e.Message.Contains("did not end within its budget", StringComparison.Ordinal));
    }

    public static TheoryData<string, string, SevenTvUsersMeResult, string> RejectedTokens => new()
    {
        { "another subject", Jwt("01SOMEONEELSE", Now, TimeSpan.FromDays(30)), new(SevenTvUsersMeOutcome.Ok, BotId), BotAccountRenewalCodes.IdentityMismatch },
        { "too short", Jwt(BotId, Now, TimeSpan.FromDays(10)), new(SevenTvUsersMeOutcome.Ok, BotId), BotAccountRenewalCodes.CallbackWithoutToken },
        { "too long", Jwt(BotId, Now, TimeSpan.FromDays(32)), new(SevenTvUsersMeOutcome.Ok, BotId), BotAccountRenewalCodes.CallbackWithoutToken },
        { "expired", Jwt(BotId, Now.AddDays(-31), TimeSpan.FromDays(30)), new(SevenTvUsersMeOutcome.Ok, BotId), BotAccountRenewalCodes.CallbackWithoutToken },
        { "not a jwt", "not-a-token", new(SevenTvUsersMeOutcome.Ok, BotId), BotAccountRenewalCodes.CallbackWithoutToken },
        { "users.me another account", Jwt(BotId, Now, TimeSpan.FromDays(30)), new(SevenTvUsersMeOutcome.Ok, "01SOMEONEELSE"), BotAccountRenewalCodes.IdentityMismatch },
        { "users.me refused", Jwt(BotId, Now, TimeSpan.FromDays(30)), new(SevenTvUsersMeOutcome.Refused), BotAccountRenewalCodes.CallbackWithoutToken },
        { "users.me unavailable", Jwt(BotId, Now, TimeSpan.FromDays(30)), new(SevenTvUsersMeOutcome.Unavailable), BotAccountRenewalCodes.Unavailable },
    };

    [Theory]
    [MemberData(nameof(RejectedTokens))]
    public async Task TokenFailingACheck_IsReportedAsItsCode_WithoutToken_AndTheFileStays(
        string because, string token, SevenTvUsersMeResult usersMe, string code)
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        var before = await File.ReadAllBytesAsync(Active);
        _api.Ticks.Enqueue(Run());
        _usersMe.Result = usersMe;
        _driver.Result = () => TwitchSessionLoginResult.Succeeded(token, [Persistent(value: "rotated")]);

        await _cycle.RunOnceAsync();

        var report = Assert.Single(_api.Reports);
        Assert.True(report.Token is null, because);
        Assert.Equal(code, report.ErrorCode);
        Assert.Equal(before, await File.ReadAllBytesAsync(Active));
    }

    [Fact]
    public async Task FileReplacedDuringTheRun_IsNotWrittenBack_AndTheTokenIsStillReported()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _driver.DuringRun = () => File.WriteAllBytes(Active, ValidFile(value: "replaced"));
        _driver.Result = () => TwitchSessionLoginResult.Succeeded(GoodToken, [Persistent(value: "rotated")]);

        await _cycle.RunOnceAsync();

        Assert.Equal(GoodToken, Assert.Single(_api.Reports).Token);
        Assert.Equal("replaced", Assert.Single((await _store.ReadAsync()).File!.Cookies).Value);
        Assert.Contains(_logger.Entries, e => e.Message.Contains("FileChanged", StringComparison.Ordinal));
    }

    [Fact]
    public async Task IncomingDuringTheRun_IsNeitherOverwrittenNorAdopted_UntilTheNextQuietTick()
    {
        await File.WriteAllBytesAsync(Active, ValidFile(value: "old"));
        _api.Ticks.Enqueue(Run());
        _driver.DuringRun = () =>
        {
            File.WriteAllBytes(Incoming, PlainList(Persistent(value: "fresh")));
            File.SetLastWriteTimeUtc(Incoming, Now);
        };
        _driver.Result = () => TwitchSessionLoginResult.Succeeded(GoodToken, [Persistent(value: "rotated")]);

        await _cycle.RunOnceAsync();

        Assert.Equal(GoodToken, Assert.Single(_api.Reports).Token);
        Assert.True(File.Exists(Incoming));
        Assert.Equal("old", Assert.Single((await _store.ReadAsync()).File!.Cookies).Value);

        // Next tick within the minute: still waiting. After a quiet minute: the fresh file wins.
        _time.Advance(TimeSpan.FromSeconds(30));
        await _cycle.RunOnceAsync();
        Assert.True(File.Exists(Incoming));
        _time.Advance(TimeSpan.FromSeconds(30));
        await _cycle.RunOnceAsync();
        Assert.False(File.Exists(Incoming));
        Assert.Equal("fresh", Assert.Single((await _store.ReadAsync()).File!.Cookies).Value);
        Assert.Contains(_logger.Entries, e => e.Message.Contains("Incoming session file adopted", StringComparison.Ordinal));
    }

    [Fact]
    public async Task InvalidIncoming_AfterTenMinutes_IsRejectedWithOneLogLine_AndTheTickUsesTheActiveFile()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        await File.WriteAllTextAsync(Incoming, "{broken");
        File.SetLastWriteTimeUtc(Incoming, Now.AddMinutes(-10));

        await _cycle.RunOnceAsync();

        Assert.Single(_logger.Entries, e => e.Message.Contains("incoming.rejected", StringComparison.Ordinal));
        Assert.Equal("valid", Assert.Single(_api.TickCalls).State);
    }

    [Fact]
    public async Task UnreadableIncoming_AfterTenMinutes_IsMovedAside_AndTheTickStillRuns()
    {
        if (OperatingSystem.IsWindows() || CannotLockOut)
        {
            return;
        }

        await File.WriteAllBytesAsync(Active, ValidFile());
        await File.WriteAllTextAsync(Incoming, "{}");
        File.SetLastWriteTimeUtc(Incoming, Now.AddMinutes(-10));
        File.SetUnixFileMode(Incoming, UnixFileMode.None);

        await _cycle.RunOnceAsync();

        Assert.True(File.Exists(Path.Combine(Path.GetDirectoryName(Incoming)!, FileBotAccountCookieStore.RejectedFileName)));
        Assert.Equal("valid", Assert.Single(_api.TickCalls).State);
    }

    [Fact]
    public async Task UnreadableActiveFile_StillSendsTheTick_AsMalformed_WithoutABrowser()
    {
        if (OperatingSystem.IsWindows() || CannotLockOut)
        {
            return; // a file mode cannot lock out root; skipped cleanly
        }

        await File.WriteAllBytesAsync(Active, ValidFile());
        File.SetUnixFileMode(Active, UnixFileMode.None);
        _api.Ticks.Enqueue(Run());

        await _cycle.RunOnceAsync();

        Assert.Equal(("malformed", (DateTime?)null), Assert.Single(_api.TickCalls));
        Assert.Equal(0, _driver.Calls);
        Assert.Empty(_api.Reports);
        Assert.Contains(_logger.Entries, e => e.Message.Contains("Unreadable", StringComparison.Ordinal));
    }

    [Fact]
    public async Task UnreadableActiveFile_ReadableAgain_ReportsValid_AndRuns()
    {
        if (OperatingSystem.IsWindows() || CannotLockOut)
        {
            return; // a file mode cannot lock out root; skipped cleanly
        }

        await File.WriteAllBytesAsync(Active, ValidFile());
        File.SetUnixFileMode(Active, UnixFileMode.None);
        await _cycle.RunOnceAsync();

        File.SetUnixFileMode(Active, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        _api.Ticks.Enqueue(Run());
        _driver.Result = () => TwitchSessionLoginResult.Succeeded(GoodToken, [Persistent()]);
        await _cycle.RunOnceAsync();

        Assert.Equal([("malformed", (DateTime?)null), ("valid", (DateTime?)PersistentExpiry)], _api.TickCalls);
        Assert.Equal(1, _driver.Calls);
        Assert.Equal(GoodToken, Assert.Single(_api.Reports).Token);
    }

    [Fact]
    public async Task RequiredCookieGoneAfterTheRun_ReportsTokenAndLostInOneReport()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _driver.Result = () => TwitchSessionLoginResult.Succeeded(GoodToken, [Other("auth-token")]);

        await _cycle.RunOnceAsync();

        var report = Assert.Single(_api.Reports);
        Assert.Equal((GoodToken, (string?)null, "lost", (DateTime?)null), (report.Token, report.ErrorCode, report.SessionState, report.SessionExpiresAtUtc));
        Assert.Equal("lost", (await _store.ReadAsync()).SessionState);
    }

    [Fact]
    public async Task Conflict_DropsTheToken_WithoutRetry()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _api.ReportAnswers.Enqueue(BotAccountApiAnswer.Conflict);
        _driver.Result = () => TwitchSessionLoginResult.Succeeded(GoodToken, [Persistent()]);

        await _cycle.RunOnceAsync();

        Assert.Single(_api.Reports);
        Assert.Single(_logger.Entries, e => e.Message.Contains("stale", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData(BotAccountApiAnswer.Unauthorized)]
    [InlineData(BotAccountApiAnswer.NotFound)]
    [InlineData(BotAccountApiAnswer.Rejected)]
    public async Task RefusedReport_IsNotRetried(BotAccountApiAnswer answer)
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _api.ReportAnswers.Enqueue(answer);

        await _cycle.RunOnceAsync();

        Assert.Single(_api.Reports);
    }

    [Fact]
    public async Task UnavailableReport_IsRetried_UntilAcknowledged()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _api.ReportAnswers.Enqueue(BotAccountApiAnswer.Unavailable);
        _api.ReportAnswers.Enqueue(BotAccountApiAnswer.NoContent);

        await _cycle.RunOnceAsync();

        Assert.Equal(2, _api.Reports.Count);
        Assert.Contains(_logger.Entries, e => e.Message.Contains("attempt 2", StringComparison.Ordinal));
    }

    [Fact]
    public async Task AbortBetweenWriteBackAndReport_LeavesTheNewFile_AfterAtMostThreeAttempts()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        for (var i = 0; i < 5; i++)
        {
            _api.ReportAnswers.Enqueue(BotAccountApiAnswer.Unavailable);
        }

        _driver.Result = () => TwitchSessionLoginResult.Succeeded(GoodToken, [Persistent(value: "rotated")]);

        await _cycle.RunOnceAsync();

        Assert.Equal(BotAccountRenewalCycle.MaxReportAttempts, _api.Reports.Count);
        Assert.Equal("rotated", Assert.Single((await _store.ReadAsync()).File!.Cookies).Value);
        Assert.Contains(_logger.Entries, e => e.Message.Contains("run_interrupted", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ReportsStopAtTheLease()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _api.ReportAnswers.Enqueue(BotAccountApiAnswer.Unavailable);
        _api.OnReport = _ => _time.Advance(BotAccountRenewalCycle.Lease);

        await _cycle.RunOnceAsync();

        Assert.Single(_api.Reports);
        Assert.Contains(_logger.Entries, e => e.Message.Contains("lease is over", StringComparison.Ordinal));
    }

    [Fact]
    public async Task NoLogLine_CarriesTheToken_ACookieValue_OrAQuery()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        _api.Ticks.Enqueue(Run());
        _api.ReportAnswers.Enqueue(BotAccountApiAnswer.Unavailable);
        _api.ReportAnswers.Enqueue(BotAccountApiAnswer.Conflict);
        _driver.Result = () => TwitchSessionLoginResult.Succeeded(GoodToken, [Persistent(value: "rotated-secret-value")]);

        await _cycle.RunOnceAsync();
        _api.Ticks.Enqueue(new BotAccountApiTick(BotAccountApiAnswer.Unauthorized));
        await _cycle.RunOnceAsync();

        Assert.NotEmpty(_logger.Entries);
        Assert.All(_logger.Entries, e =>
        {
            Assert.DoesNotContain("eyJ", e.Message, StringComparison.Ordinal);
            Assert.DoesNotContain(PersistentValue, e.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("rotated-secret-value", e.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("?", e.Message, StringComparison.Ordinal);
        });
    }

    // #487 T19 (AK74/AK75): across every outcome of a run (success, a token failing a check, a driver that throws with the
    // secrets in its message, a failed write-back, every answer of the API, a rejected incoming file) no log line, exception
    // text included, holds the JWT or a segment, a cookie value, `auth-token=`, `persistent=`, `Bearer` or an address with
    // `code=`.
    [Fact]
    public async Task EveryOutcome_LogsNoJwtNoCookieValueAndNoAddressWithACode()
    {
        const string Secrets = "auth-token=rotated-secret-value persistent=rotated-secret-value https://id.twitch.tv/?code=oauth-code-123456 Bearer abc";
        var good = GoodToken;
        var wrongSubject = Jwt("someone-else", Now.AddMinutes(-1), TimeSpan.FromDays(30));
        var tooShort = Jwt(BotId, Now.AddMinutes(-1), TimeSpan.FromDays(3));
        await File.WriteAllBytesAsync(Active, ValidFile());

        async Task RunWith(Func<TwitchSessionLoginResult> result, BotAccountApiAnswer? report = null)
        {
            _api.Ticks.Enqueue(Run());
            if (report is { } answer)
            {
                _api.ReportAnswers.Enqueue(answer);
            }

            _driver.Throw = null;
            _driver.Result = result;
            await _cycle.RunOnceAsync();
        }

        await RunWith(() => TwitchSessionLoginResult.Succeeded(good, [Persistent(value: "rotated-secret-value")]));
        await RunWith(() => TwitchSessionLoginResult.Succeeded(good, [Persistent(value: "rotated-secret-value")]), BotAccountApiAnswer.Conflict);
        await RunWith(() => TwitchSessionLoginResult.Succeeded(good, [Persistent(value: "rotated-secret-value")]), BotAccountApiAnswer.Unavailable);
        await RunWith(() => TwitchSessionLoginResult.Succeeded(wrongSubject, [Persistent(value: "rotated-secret-value")]));
        await RunWith(() => TwitchSessionLoginResult.Succeeded(tooShort, [Persistent(value: "rotated-secret-value")]));
        await RunWith(() => TwitchSessionLoginResult.Failed(BotAccountRenewalCodes.NavigationTimeout));
        _api.Ticks.Enqueue(Run());
        _driver.Throw = new InvalidOperationException(Secrets + " " + good);
        await _cycle.RunOnceAsync();
        _driver.Throw = null;
        _usersMe.Result = new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Ok, BotId);
        await File.WriteAllTextAsync(Incoming, Secrets);
        File.SetLastWriteTimeUtc(Incoming, Now.AddMinutes(-30).ToUniversalTime());
        _api.Ticks.Enqueue(new BotAccountApiTick(BotAccountApiAnswer.Unauthorized));
        await _cycle.RunOnceAsync();

        Assert.NotEmpty(_logger.Entries);
        var forbidden = new[]
        {
            good, good.Split('.')[1], good.Split('.')[2], wrongSubject, tooShort, PersistentValue, "rotated-secret-value",
            "auth-token=", "persistent=", "code=", "Bearer", "eyJ",
        };
        foreach (var entry in _logger.Entries)
        {
            foreach (var value in forbidden)
            {
                Assert.False(entry.Message.Contains(value, StringComparison.Ordinal), $"A {entry.Level} line contains a forbidden value of {value.Length} characters.");
            }
        }
    }

    private List<string> Warnings(string containing) =>
        [.. _logger.Entries.Where(e => e.Level == LogLevel.Warning && e.Message.Contains(containing, StringComparison.Ordinal)).Select(e => e.Message)];

    private static BotAccountApiTick Run() => new(BotAccountApiAnswer.Run, RunId, BotId);
}
