using System.Data.Common;
using System.Text;
using System.Text.Json;
using EmotePurge.Core.Entities;
using EmotePurge.Core.Messaging;
using EmotePurge.Core.Services;
using EmotePurge.Infrastructure.BotAccount;
using EmotePurge.Infrastructure.Persistence;
using EmotePurge.Infrastructure.Tests.Fakes;
using EmotePurge.Infrastructure.Tests.Fixtures;
using EmotePurge.Infrastructure.Tests.Unit;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Xunit;

namespace EmotePurge.Infrastructure.Tests.Integration;

// The API half of the automatic renewal (#487, plan 2.13, spec 18.4, 18.5; T16) against real Postgres in a database of
// its own: the sign of life and the claim, the fence of a result, the swap and its refusals, every race of the T16 list
// (a blocked run with one event in between, two ticks at once, a rotation while a request waits for the row lock, a
// swap against an open FOR SHARE send transaction), "renew now", the back-off, the alarm audit and the machine secret.
// The sealer is the real one with a generated key; the opener only reads seals back.
[Collection("Postgres")]
public class BotAccountRenewalServiceTests(PostgresFixture fixture) : IAsyncLifetime
{
    private const string DatabaseName = "bot_account_renewal_service_tests";
    private const string Bot = "01BOTSEVENTVID";

    private static readonly SemaphoreSlim DatabaseGate = new(1, 1);
    private static bool _databaseReady;

    private static readonly AuditActor Actor = new("900001", "someadmin");

    private readonly HandWoundTimeProvider _clock = new();
    private readonly IRedisPublisher _publisher = Substitute.For<IRedisPublisher>();
    private readonly RsaBotAccountTokenSealer _sealer = new(BotAccountTokenKeys.ImportPublicKey(BotAccountTestKeys.PublicKey));
    private readonly BotAccountRenewerSecretHolder _holder = new();
    private readonly string _secret = BotAccountRenewerSecretTests.NewSecret();

    private DateTime Now => _clock.Now.UtcDateTime;

    private byte[] Hash => BotAccountRenewerSecret.Hash(_secret);

    public async Task InitializeAsync()
    {
        await DatabaseGate.WaitAsync();
        try
        {
            if (!_databaseReady)
            {
                await using (var admin = fixture.CreateDbContext())
                {
                    // A constant name, not user input; CREATE DATABASE cannot be parameterised.
#pragma warning disable EF1002
                    await admin.Database.ExecuteSqlRawAsync($"CREATE DATABASE {DatabaseName}");
#pragma warning restore EF1002
                }

                await using var migrate = CreateDb();
                await migrate.Database.MigrateAsync();
                _databaseReady = true;
            }
        }
        finally
        {
            DatabaseGate.Release();
        }

        await using var reset = CreateDb();
        await reset.Database.ExecuteSqlRawAsync("""TRUNCATE "BotAccountCredentials", "AuditLogEntries";""");
    }

    public Task DisposeAsync()
    {
        _sealer.Dispose();
        return Task.CompletedTask;
    }

    // ------------------------------------------------------------------------------------ tick

    [Theory]
    [InlineData("noRow")]
    [InlineData("noSecret")]
    [InlineData("wrongSecret")]
    public async Task Tick_WithoutTheCurrentSecretUnderTheLock_IsUnauthorized_AndWritesNothing(string state)
    {
        if (state != "noRow")
        {
            await SeedDueAsync(row => row.RenewerSecretHash = state == "noSecret" ? null : BotAccountRenewerSecret.HashHex(BotAccountRenewerSecretTests.NewSecret()));
        }

        var before = await TryLoadAsync();
        var result = await Sut().TickAsync(Hash, Tick());

        Assert.Equal(BotAccountTickKind.Unauthorized, result.Kind);
        Assert.Equivalent(before, await TryLoadAsync());
        Assert.Empty(await AuditAsync());
    }

    [Fact]
    public async Task Tick_NotDue_BooksOnlyTheSignOfLife()
    {
        await SeedDueAsync(row => row.ExpiresAtUtc = Now.AddDays(25));
        var sessionEnds = Now.AddDays(150);

        var result = await Sut().TickAsync(Hash, new BotAccountTick(TwitchSessionStates.Valid, sessionEnds));

        Assert.Equal(BotAccountTickKind.NothingToDo, result.Kind);
        var row = await LoadAsync();
        Assert.Equal((Now, TwitchSessionStates.Valid, sessionEnds), (row.RenewerSeenAtUtc, row.TwitchSessionState, row.TwitchSessionExpiresAtUtc));
        Assert.Null(row.RenewalRunId);
        Assert.Equal(0, row.RenewalFailureCount);
    }

    // Edge case: no valid file at the renewer: the expiry is booked empty, the state malformed, and no run is claimed.
    [Fact]
    public async Task Tick_WithASessionMalformed_ClaimsNoRun_AndBooksItEmpty()
    {
        await SeedDueAsync(row => row.TwitchSessionExpiresAtUtc = Now.AddDays(100));

        var result = await Sut().TickAsync(Hash, new BotAccountTick(TwitchSessionStates.Malformed, null));

        Assert.Equal(BotAccountTickKind.NothingToDo, result.Kind);
        var row = await LoadAsync();
        Assert.Equal((TwitchSessionStates.Malformed, (DateTime?)null, (Guid?)null), (row.TwitchSessionState, row.TwitchSessionExpiresAtUtc, row.RenewalRunId));
    }

    // AK119: the failed attempt is booked before the browser starts.
    [Fact]
    public async Task Tick_Due_ClaimsARun_WithTheAttemptPreBooked()
    {
        await SeedDueAsync(row => row.RenewalRequestedAtUtc = Now.AddMinutes(-2));

        var result = await Sut().TickAsync(Hash, Tick());

        Assert.Equal(BotAccountTickKind.Run, result.Kind);
        Assert.Equal(Bot, result.BotSevenTvUserId);
        var row = await LoadAsync();
        Assert.Equal(result.RunId, row.RenewalRunId);
        Assert.Equal((Now, Now.AddMinutes(-2), 3, 1L), (row.RenewalRunStartedAtUtc!.Value, row.RenewalRunRequestedAtUtc!.Value, row.RenewalRunCredentialVersion!.Value, row.RenewalRunKillSwitchVersion!.Value));
        Assert.Equal((1, Now.AddHours(1)), (row.RenewalFailureCount, row.NextRenewalAttemptAtUtc!.Value));
        Assert.Empty(await AuditAsync());
    }

    // AK115: with the kill switch no run.
    [Fact]
    public async Task Tick_WithTheKillSwitch_ClaimsNoRun()
    {
        await SeedDueAsync(row => row.KillSwitch = true);

        Assert.Equal(BotAccountTickKind.NothingToDo, (await Sut().TickAsync(Hash, Tick())).Kind);
    }

    [Fact]
    public async Task Tick_DuringAnOpenRun_IsNothingToDo()
    {
        await SeedDueAsync();
        var claimed = await Sut().TickAsync(Hash, Tick());
        _clock.Advance(TimeSpan.FromMinutes(4));

        var second = await Sut().TickAsync(Hash, Tick());

        Assert.Equal(BotAccountTickKind.NothingToDo, second.Kind);
        Assert.Equal(claimed.RunId, (await LoadAsync()).RenewalRunId);
    }

    // Edge case and AK119: a run without a result becomes run_interrupted at the next tick after the lease; a new run is
    // claimed in the same tick once the back-off allows it.
    [Fact]
    public async Task Tick_AfterTheLease_BooksRunInterrupted_ThenANewRunOnceTheBackoffAllows()
    {
        await SeedDueAsync();
        var first = await Sut().TickAsync(Hash, Tick());

        _clock.Advance(TimeSpan.FromMinutes(6));
        var afterLease = await Sut().TickAsync(Hash, Tick());
        var row = await LoadAsync();
        Assert.Equal(BotAccountTickKind.NothingToDo, afterLease.Kind);
        Assert.Equal((first.RunId, BotAccountRenewalCodes.RunInterrupted, BotAccountRenewalCodes.RunInterrupted), (row.LastRenewalRunId, row.LastRenewalRunOutcome, row.LastRenewalErrorCode));
        Assert.Null(row.RenewalRunId);
        Assert.Null(row.RenewalRunStartedAtUtc);

        _clock.Advance(TimeSpan.FromMinutes(55));
        var second = await Sut().TickAsync(Hash, Tick());
        Assert.Equal(BotAccountTickKind.Run, second.Kind);
        Assert.NotEqual(first.RunId, second.RunId);
        Assert.Equal(2, (await LoadAsync()).RenewalFailureCount);
    }

    // Edge case and AK119: two ticks at once (two renewer instances) meet at the row lock; exactly one gets a run.
    [Fact]
    public async Task TwoConcurrentTicks_ClaimExactlyOneRun()
    {
        await SeedDueAsync();

        await using var holder = CreateDb();
        Task<BotAccountTickResult> a, b;
        await using (var transaction = await holder.Database.BeginTransactionAsync())
        {
            await holder.Database.ExecuteSqlRawAsync("""SELECT 1 FROM "BotAccountCredentials" WHERE "Id" = 1 FOR UPDATE""");
            a = Task.Run(() => Sut().TickAsync(Hash, Tick()));
            b = Task.Run(() => Sut().TickAsync(Hash, Tick()));
            await Task.Delay(500);
            Assert.False(a.IsCompleted || b.IsCompleted);
            await transaction.CommitAsync();
        }

        var kinds = (await Task.WhenAll(a, b)).Select(r => r.Kind).Order().ToArray();
        Assert.Equal([BotAccountTickKind.NothingToDo, BotAccountTickKind.Run], kinds);
        Assert.Equal(1, (await LoadAsync()).RenewalFailureCount);
    }

    // ------------------------------------------------------------------------------------ result: swap

    // AK111: CredentialVersion + 1, IdentityVersion unchanged, the bot id and the account untouched; the worker gets the
    // new token unverified-in-practice (LastVerifiedAtUtc empty, status valid) and one nudge.
    [Fact]
    public async Task Result_WithAGoodToken_SwapsIt()
    {
        await SeedDueAsync(row => row.LastErrorCode = "stale");
        var run = await Sut().TickAsync(Hash, Tick());
        var token = Jwt(Now.AddDays(30));
        var sessionEnds = Now.AddDays(140);

        var outcome = await Sut().ReportRunAsync(Hash, run.RunId!.Value, new BotAccountRunReport(token, null, TwitchSessionStates.Valid, sessionEnds));

        Assert.Equal(BotAccountRunReportOutcome.Acknowledged, outcome);
        var row = await LoadAsync();
        Assert.Equal(token, Open(row.SealedToken));
        Assert.Equal((Now.AddDays(30), Now, BotAccountStatus.Valid), (row.ExpiresAtUtc!.Value, row.SetAtUtc!.Value, row.Status));
        Assert.Null(row.LastErrorCode);
        Assert.Null(row.LastVerifiedAtUtc);
        Assert.Equal((4, 2, Bot, false, 1L, 9L), (row.CredentialVersion, row.IdentityVersion, row.BotSevenTvUserId, row.KillSwitch, row.KillSwitchVersion, row.RunnerEpoch));
        Assert.Equal((0, (DateTime?)null, Now, (string?)null), (row.RenewalFailureCount, row.NextRenewalAttemptAtUtc, row.LastRenewalSucceededAtUtc!.Value, row.LastRenewalErrorCode));
        Assert.Equal((run.RunId, BotAccountRenewalCodes.Succeeded), (row.LastRenewalRunId, row.LastRenewalRunOutcome));
        Assert.Null(row.RenewalRunId);
        Assert.Null(row.RenewalRunCredentialVersion);
        Assert.Equal((TwitchSessionStates.Valid, sessionEnds), (row.TwitchSessionState, row.TwitchSessionExpiresAtUtc!.Value));

        var entry = Assert.Single(await AuditAsync());
        Assert.Equal((AuditActions.BotAccountRenewed, AuditActor.System.TwitchUserId), (entry.Action, entry.ActorTwitchUserId));
        using var details = JsonDocument.Parse(entry.DetailsJson!);
        Assert.Equal(["expiresAtUtc", "previousExpiresAtUtc"], details.RootElement.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.Equal(Now.AddDays(10), details.RootElement.GetProperty("previousExpiresAtUtc").GetDateTime());
        Assert.DoesNotContain(token, entry.DetailsJson!, StringComparison.Ordinal);
        await _publisher.Received(1).PublishAsync(BotCommands.Channel, BotCommands.BotAccountPrefix, Arg.Any<CancellationToken>());
    }

    // An expired token is renewed too (spec 18.4: valid or expired), and comes back valid.
    [Fact]
    public async Task Result_SwapsAnExpiredToken()
    {
        await SeedDueAsync(row =>
        {
            row.Status = BotAccountStatus.Expired;
            row.ExpiresAtUtc = Now.AddDays(-1);
        });
        var run = await Sut().TickAsync(Hash, Tick());

        await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30))));

        Assert.Equal(BotAccountStatus.Valid, (await LoadAsync()).Status);
    }

    public static TheoryData<string> EventsDuringABlockedRun => new()
    {
        "putToken", "deleteToken", "killSwitchOn", "killSwitchOnAndOff", "workerInvalid",
    };

    // Edge case and AK111: a blocked run (claimed, result later) with one event in between does not swap; the token
    // stays as the event left it and swap_rejected is booked.
    [Theory]
    [MemberData(nameof(EventsDuringABlockedRun))]
    public async Task BlockedRun_WithAnEventInBetween_DoesNotSwap(string happening)
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());
        switch (happening)
        {
            case "putToken":
                Assert.Equal(BotAccountTokenSetOutcome.Set, await Admin().SetTokenAsync(Jwt(Now.AddDays(20), subject: "01HANDSET"), Actor));
                break;
            case "deleteToken":
                Assert.True(await Admin().DeleteTokenAsync(Actor));
                break;
            case "killSwitchOn":
                await Admin().SetKillSwitchAsync(true, Actor);
                break;
            case "killSwitchOnAndOff":
                await Admin().SetKillSwitchAsync(true, Actor);
                await Admin().SetKillSwitchAsync(false, Actor);
                break;
            case "workerInvalid":
                await ExecuteAsync("""UPDATE "BotAccountCredentials" SET "Status" = 'invalid', "LastErrorCode" = 'token_unauthorized'""");
                break;
        }

        var before = await LoadAsync();
        _publisher.ClearReceivedCalls();

        var outcome = await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30))));

        Assert.Equal(BotAccountRunReportOutcome.Acknowledged, outcome);
        var row = await LoadAsync();
        Assert.Equal(
            (before.SealedToken, before.Status, before.ExpiresAtUtc, before.CredentialVersion, before.IdentityVersion),
            (row.SealedToken, row.Status, row.ExpiresAtUtc, row.CredentialVersion, row.IdentityVersion));
        Assert.Equal((BotAccountRenewalCodes.SwapRejected, BotAccountRenewalCodes.SwapRejected), (row.LastRenewalRunOutcome, row.LastRenewalErrorCode));
        Assert.DoesNotContain(await AuditAsync(), e => e.Action == AuditActions.BotAccountRenewed);
        Assert.Empty(_publisher.ReceivedCalls());
    }

    // AK111: invalid stays invalid after exp; the swap never revives it.
    [Fact]
    public async Task Invalid_IsNeverClaimed_EvenAfterExp()
    {
        await SeedDueAsync(row =>
        {
            row.Status = BotAccountStatus.Invalid;
            row.ExpiresAtUtc = Now.AddDays(-1);
            row.RenewalRequestedAtUtc = Now;
        });

        Assert.Equal(BotAccountTickKind.NothingToDo, (await Sut().TickAsync(Hash, Tick())).Kind);
        Assert.Equal(BotAccountStatus.Invalid, (await LoadAsync()).Status);
    }

    // Edge case: a new run after the lease. The fence of Revision 5 decides before any swap check: the tick that claimed
    // the new run closed the old one as run_interrupted, so the old run's late result is acknowledged as a repeat (204)
    // without any effect; once a later run has closed too, it is plainly stale (409). The token stays either way.
    [Fact]
    public async Task BlockedRun_WithANewRunAfterTheLease_DoesNotSwap()
    {
        await SeedDueAsync();
        var old = await Sut().TickAsync(Hash, Tick());
        _clock.Advance(TimeSpan.FromHours(1).Add(TimeSpan.FromMinutes(1)));
        var renewed = await Sut().TickAsync(Hash, Tick());
        Assert.Equal(BotAccountTickKind.Run, renewed.Kind);
        var before = await LoadAsync();

        var outcome = await Sut().ReportRunAsync(Hash, old.RunId!.Value, Report(Jwt(Now.AddDays(30))));

        Assert.Equal(BotAccountRunReportOutcome.Acknowledged, outcome);
        Assert.Equivalent(before, await LoadAsync());
        Assert.Equal(OldToken, Open(before.SealedToken));

        await Sut().ReportRunAsync(Hash, renewed.RunId!.Value, new BotAccountRunReport(null, BotAccountRenewalCodes.Unavailable, TwitchSessionStates.Valid, null));
        before = await LoadAsync();
        Assert.Equal(BotAccountRunReportOutcome.Stale, await Sut().ReportRunAsync(Hash, old.RunId.Value, Report(Jwt(Now.AddDays(30)))));
        Assert.Equivalent(before, await LoadAsync());
    }

    [Fact]
    public async Task Result_WithAnotherKeyFingerprint_IsKeyMismatch()
    {
        await SeedDueAsync(row => row.TokenKeyFingerprint = "0000");
        var run = await Sut().TickAsync(Hash, Tick());

        await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30))));

        var row = await LoadAsync();
        Assert.Equal((BotAccountRenewalCodes.KeyMismatch, 3), (row.LastRenewalErrorCode, row.CredentialVersion));
        Assert.Equal(OldToken, Open(row.SealedToken));
    }

    [Fact]
    public async Task Result_WithAnotherSubject_IsIdentityMismatch()
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());

        await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30), subject: "01SOMEONEELSE")));

        var row = await LoadAsync();
        Assert.Equal((BotAccountRenewalCodes.IdentityMismatch, 3), (row.LastRenewalErrorCode, row.CredentialVersion));
        Assert.Equal(OldToken, Open(row.SealedToken));
    }

    [Theory]
    [InlineData("notLater")]
    [InlineData("lifetime")]
    [InlineData("malformed")]
    public async Task Result_WithAnUnfitJwt_IsSwapRejected(string unfit)
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());
        var token = unfit switch
        {
            "notLater" => Jwt(Now.AddDays(10), issuedAt: Now.AddDays(-20)),
            "lifetime" => Jwt(Now.AddDays(60)),
            _ => "not-a-jwt",
        };

        await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(token));

        var row = await LoadAsync();
        Assert.Equal((BotAccountRenewalCodes.SwapRejected, 3), (row.LastRenewalErrorCode, row.CredentialVersion));
        Assert.Equal(OldToken, Open(row.SealedToken));
    }

    // ------------------------------------------------------------------------------------ result: fence (Revision 5)

    // S5-2: a result after the lease but before the next tick is without effect: 409, token, counter, code and audit
    // unchanged; the next tick then books run_interrupted.
    [Fact]
    public async Task Result_AfterTheLease_BeforeTheNextTick_IsStale_AndChangesNothing()
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());
        _clock.Advance(TimeSpan.FromMinutes(5));
        var before = await LoadAsync();

        var outcome = await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30))));

        Assert.Equal(BotAccountRunReportOutcome.Stale, outcome);
        Assert.Equivalent(before, await LoadAsync());
        Assert.Empty(await AuditAsync());
        Assert.Empty(_publisher.ReceivedCalls());
    }

    [Fact]
    public async Task Result_WithAForeignRunId_IsStale()
    {
        await SeedDueAsync();
        await Sut().TickAsync(Hash, Tick());
        var before = await LoadAsync();

        Assert.Equal(BotAccountRunReportOutcome.Stale, await Sut().ReportRunAsync(Hash, Guid.NewGuid(), Report(Jwt(Now.AddDays(30)))));
        Assert.Equivalent(before, await LoadAsync());
    }

    // S5-2: a repeat after a lost answer is 204 and changes nothing; a success never turns into swap_rejected.
    [Fact]
    public async Task Result_RepeatOfABookedSuccess_IsAcknowledged_AndNeverBecomesSwapRejected()
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());
        var token = Jwt(Now.AddDays(30));
        await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(token));
        var before = await LoadAsync();
        var audit = (await AuditAsync()).Count;

        var same = await Sut().ReportRunAsync(Hash, run.RunId.Value, Report(token));
        var other = await Sut().ReportRunAsync(Hash, run.RunId.Value, new BotAccountRunReport(null, BotAccountRenewalCodes.Unavailable, TwitchSessionStates.Lost, null));

        Assert.Equal((BotAccountRunReportOutcome.Acknowledged, BotAccountRunReportOutcome.Acknowledged), (same, other));
        Assert.Equivalent(before, await LoadAsync());
        Assert.Equal(BotAccountRenewalCodes.Succeeded, before.LastRenewalRunOutcome);
        Assert.Equal(audit, (await AuditAsync()).Count);
    }

    [Fact]
    public async Task Result_RepeatOfABookedSwapRejected_IsAcknowledged_AndChangesNothing()
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());
        await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report("not-a-jwt"));
        var before = await LoadAsync();

        Assert.Equal(BotAccountRunReportOutcome.Acknowledged, await Sut().ReportRunAsync(Hash, run.RunId.Value, Report(Jwt(Now.AddDays(30)))));
        Assert.Equivalent(before, await LoadAsync());
    }

    // Edge case and AK119: a run closed as run_interrupted or run_revoked has its receipt; its result is 204 without
    // effect.
    [Theory]
    [InlineData(BotAccountRenewalCodes.RunInterrupted)]
    [InlineData(BotAccountRenewalCodes.RunRevoked)]
    public async Task Result_ForARunClosedAsInterruptedOrRevoked_IsAcknowledgedWithoutEffect(string closedAs)
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());
        var hash = Hash;
        if (closedAs == BotAccountRenewalCodes.RunInterrupted)
        {
            _clock.Advance(TimeSpan.FromMinutes(6));
            await Sut().TickAsync(Hash, Tick());
        }
        else
        {
            // A rotation: the renewer comes back with the new secret and the old run's result.
            var rotated = BotAccountRenewerSecretTests.NewSecret();
            Assert.Equal(BotAccountRenewerSecretSetOutcome.Set, await Sut().SetRenewerSecretAsync(rotated, Actor));
            hash = BotAccountRenewerSecret.Hash(rotated);
        }

        var before = await LoadAsync();
        Assert.Equal((run.RunId, closedAs), (before.LastRenewalRunId, before.LastRenewalRunOutcome));

        Assert.Equal(BotAccountRunReportOutcome.Acknowledged, await Sut().ReportRunAsync(hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30)))));
        Assert.Equivalent(before, await LoadAsync());
    }

    // S5-7 and AK111: a JWT reported with the session lost is swapped, and lost is booked in the same commit; the alarm
    // "Twitch session ends" stands even if the renewer falls silent afterwards.
    [Fact]
    public async Task Result_AGoodJwtWithTheSessionLost_SwapsAndBooksLost_AndTheAlarmStays()
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());

        await Sut().ReportRunAsync(Hash, run.RunId!.Value, new BotAccountRunReport(Jwt(Now.AddDays(30)), null, TwitchSessionStates.Lost, null));

        var row = await LoadAsync();
        Assert.Equal((4, TwitchSessionStates.Lost, BotAccountRenewalCodes.Succeeded), (row.CredentialVersion, row.TwitchSessionState, row.LastRenewalRunOutcome));
        await ExecuteAsync("""UPDATE "BotAccountCredentials" SET "LastVerifiedCredentialVersion" = "CredentialVersion" """);

        _clock.Advance(TimeSpan.FromHours(2));
        Assert.Equal([BotAccountAlertReasons.TwitchSessionEnding], (await Admin().GetAsync()).AlertReasons);
    }

    // S5-9: after a swap the gate stays open until the worker verified the new version: 15 minutes later "unverified",
    // after the verification 200.
    [Fact]
    public async Task Swap_WithoutTheWorkersVerification_AlarmsAfter15Minutes_UntilItIsVerified()
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());
        await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30))));

        _clock.Advance(TimeSpan.FromMinutes(15));
        await Sut().TickAsync(Hash, Tick());
        Assert.Empty((await Admin().GetAsync()).AlertReasons);

        _clock.Advance(TimeSpan.FromMinutes(1));
        await Sut().TickAsync(Hash, Tick());
        Assert.Equal([BotAccountAlertReasons.TokenUnverified], (await Admin().GetAsync()).AlertReasons);

        await ExecuteAsync("""UPDATE "BotAccountCredentials" SET "LastVerifiedCredentialVersion" = "CredentialVersion", "LastVerifiedAtUtc" = now()""");
        Assert.Empty((await Admin().GetAsync()).AlertReasons);
    }

    // ------------------------------------------------------------------------------------ "renew now" (AK119)

    // A click is acknowledged exactly once: the run that took it over succeeds, and two more ticks claim nothing.
    [Fact]
    public async Task RenewNow_IsAcknowledgedOnce_TwoFurtherTicksClaimNothing()
    {
        await SeedDueAsync(row => row.ExpiresAtUtc = Now.AddDays(25));
        Assert.True(await Sut().RequestRenewalAsync(Actor));
        var run = await Sut().TickAsync(Hash, Tick());
        Assert.Equal(BotAccountTickKind.Run, run.Kind);

        await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30))));

        Assert.Null((await LoadAsync()).RenewalRequestedAtUtc);
        _clock.Advance(TimeSpan.FromMinutes(5));
        Assert.Equal(BotAccountTickKind.NothingToDo, (await Sut().TickAsync(Hash, Tick())).Kind);
        _clock.Advance(TimeSpan.FromMinutes(5));
        Assert.Equal(BotAccountTickKind.NothingToDo, (await Sut().TickAsync(Hash, Tick())).Kind);
    }

    // A second click during a run stays pending after its success and gets a run of its own.
    [Fact]
    public async Task RenewNow_ASecondClickDuringARun_StaysPending()
    {
        await SeedDueAsync(row => row.ExpiresAtUtc = Now.AddDays(25));
        await Sut().RequestRenewalAsync(Actor);
        var run = await Sut().TickAsync(Hash, Tick());
        _clock.Advance(TimeSpan.FromMinutes(1));
        await Sut().RequestRenewalAsync(Actor);
        var secondClick = Now;

        await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30))));

        Assert.Equal(secondClick, (await LoadAsync()).RenewalRequestedAtUtc);
        Assert.Equal(BotAccountTickKind.Run, (await Sut().TickAsync(Hash, Tick())).Kind);
    }

    // A definite error acknowledges the click, a transient one does not.
    [Theory]
    [InlineData(BotAccountRenewalCodes.ConsentRequired, true)]
    [InlineData(BotAccountRenewalCodes.NavigationTimeout, false)]
    public async Task RenewNow_IsAcknowledgedByADefiniteError_NotByATransientOne(string code, bool acknowledged)
    {
        await SeedDueAsync(row => row.ExpiresAtUtc = Now.AddDays(25));
        await Sut().RequestRenewalAsync(Actor);
        var run = await Sut().TickAsync(Hash, Tick());

        await Sut().ReportRunAsync(Hash, run.RunId!.Value, new BotAccountRunReport(null, code, TwitchSessionStates.Valid, Now.AddDays(100)));

        var row = await LoadAsync();
        Assert.Equal(acknowledged, row.RenewalRequestedAtUtc is null);
        Assert.Equal((code, code, 1), (row.LastRenewalRunOutcome, row.LastRenewalErrorCode, row.RenewalFailureCount));
        Assert.Equal(OldToken, Open(row.SealedToken));
    }

    [Fact]
    public async Task RenewNow_WithASwitchOff_WritesNothing()
    {
        await SeedDueAsync();

        Assert.False(await Sut(renewal: false).RequestRenewalAsync(Actor));
        Assert.Null((await LoadAsync()).RenewalRequestedAtUtc);
        Assert.Empty(await AuditAsync());
    }

    [Fact]
    public async Task RenewNow_StampsRequestAndNextAttempt_WithAnAuditEntry()
    {
        await SeedDueAsync(row => row.NextRenewalAttemptAtUtc = Now.AddHours(8));

        Assert.True(await Sut().RequestRenewalAsync(Actor));

        var row = await LoadAsync();
        Assert.Equal((Now, Now), (row.RenewalRequestedAtUtc!.Value, row.NextRenewalAttemptAtUtc!.Value));
        var entry = Assert.Single(await AuditAsync());
        Assert.Equal((AuditActions.BotAccountRenewRequested, Actor.TwitchUserId, (string?)null), (entry.Action, entry.ActorTwitchUserId, entry.DetailsJson));
    }

    // ------------------------------------------------------------------------------------ back-off and alarm audit

    // Edge case: back-off 1, 2, 4, 8, 12, 12 hours, pre-booked with every claim.
    [Fact]
    public async Task Backoff_IsPreBookedWithEveryClaim()
    {
        await SeedDueAsync();
        var waits = new List<double>();
        for (var attempt = 0; attempt < 6; attempt++)
        {
            var run = await Sut().TickAsync(Hash, Tick());
            Assert.Equal(BotAccountTickKind.Run, run.Kind);
            var claimedAt = Now;
            await Sut().ReportRunAsync(Hash, run.RunId!.Value, new BotAccountRunReport(null, BotAccountRenewalCodes.Unavailable, TwitchSessionStates.Valid, null));
            var next = (await LoadAsync()).NextRenewalAttemptAtUtc!.Value;
            waits.Add((next - claimedAt).TotalHours);

            _clock.Advance(next - claimedAt - TimeSpan.FromMinutes(1));
            Assert.Equal(BotAccountTickKind.NothingToDo, (await Sut().TickAsync(Hash, Tick())).Kind);
            _clock.Advance(TimeSpan.FromMinutes(1));
        }

        Assert.Equal([1d, 2, 4, 8, 12, 12], waits);
        Assert.Equal(6, (await LoadAsync()).RenewalFailureCount);
    }

    // botAccount.renewalFailed only on the change into the alarm state: at the third transient failure, not again at the
    // fourth; a success leaves it, and a definite error enters it at once.
    [Fact]
    public async Task RenewalFailedAudit_OnlyOnTheChangeIntoTheAlarm()
    {
        await SeedDueAsync();
        for (var attempt = 1; attempt <= 4; attempt++)
        {
            var run = await Sut().TickAsync(Hash, Tick());
            await Sut().ReportRunAsync(Hash, run.RunId!.Value, new BotAccountRunReport(null, BotAccountRenewalCodes.CallbackWithoutToken, TwitchSessionStates.Valid, null));
            Assert.Equal(attempt >= 3 ? 1 : 0, (await AuditAsync()).Count(e => e.Action == AuditActions.BotAccountRenewalFailed));
            _clock.Advance(TimeSpan.FromHours(12));
        }

        var success = await Sut().TickAsync(Hash, Tick());
        await Sut().ReportRunAsync(Hash, success.RunId!.Value, Report(Jwt(Now.AddDays(30))));
        await Sut().RequestRenewalAsync(Actor);
        var definite = await Sut().TickAsync(Hash, Tick());
        await Sut().ReportRunAsync(Hash, definite.RunId!.Value, new BotAccountRunReport(null, BotAccountRenewalCodes.TwitchLoginRequired, TwitchSessionStates.Lost, null));

        var failures = (await AuditAsync()).Where(e => e.Action == AuditActions.BotAccountRenewalFailed).ToList();
        Assert.Equal(2, failures.Count);
        Assert.Contains(BotAccountRenewalCodes.TwitchLoginRequired, failures[1].DetailsJson!, StringComparison.Ordinal);
    }

    // ------------------------------------------------------------------------------------ races on the row lock

    public static TheoryData<string, string> ChangesWhileARequestWaits => new()
    {
        { "tick", "revoke" }, { "tick", "rotate" }, { "result", "revoke" }, { "result", "rotate" },
    };

    // S5-4 and AK109: a rotation or revocation committed while an authenticated request waits for the row lock: the
    // request then finds the new hash under the lock, answers 401 and writes nothing.
    [Theory]
    [MemberData(nameof(ChangesWhileARequestWaits))]
    public async Task RotationOrRevocation_WhileARequestWaitsForTheRowLock_Is401WithoutAWrite(string request, string change)
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());
        _clock.Advance(TimeSpan.FromMinutes(1));

        await using var holder = CreateDb();
        Task<bool> unauthorized;
        await using (var transaction = await holder.Database.BeginTransactionAsync())
        {
            await holder.Database.ExecuteSqlRawAsync("""SELECT 1 FROM "BotAccountCredentials" WHERE "Id" = 1 FOR UPDATE""");
            unauthorized = request == "tick"
                ? Task.Run(async () => (await Sut().TickAsync(Hash, Tick())).Kind == BotAccountTickKind.Unauthorized)
                : Task.Run(async () => await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30)))) == BotAccountRunReportOutcome.Unauthorized);
            await Task.Delay(500);
            Assert.False(unauthorized.IsCompleted);

            // What the admin route commits for a rotation or revocation: the hash changes and the open run is closed.
            var newHash = change == "rotate" ? BotAccountRenewerSecret.HashHex(BotAccountRenewerSecretTests.NewSecret()) : null;
            await holder.Database.ExecuteSqlInterpolatedAsync(
                $"""
                 UPDATE "BotAccountCredentials" SET "RenewerSecretHash" = {newHash}, "LastRenewalRunId" = "RenewalRunId",
                     "LastRenewalRunOutcome" = 'run_revoked', "RenewalRunId" = NULL, "RenewalRunStartedAtUtc" = NULL
                 """);
            await transaction.CommitAsync();
        }

        var before = await LoadAsync();
        Assert.True(await unauthorized);
        var row = await LoadAsync();
        Assert.Equivalent(before, row);
        Assert.Equal(Now.AddMinutes(-1), row.RenewerSeenAtUtc);
        Assert.Equal(3, row.CredentialVersion);
    }

    // Setting and revoking the secret close an open run as run_revoked; it counts for no alarm (its attempt is taken back).
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task SetOrRevokeSecret_ClosesAnOpenRun_AsRunRevoked(bool rotate)
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());

        if (rotate)
        {
            await Sut().SetRenewerSecretAsync(BotAccountRenewerSecretTests.NewSecret(), Actor);
        }
        else
        {
            Assert.True(await Sut().DeleteRenewerSecretAsync(Actor));
        }

        var row = await LoadAsync();
        Assert.Equal((run.RunId, BotAccountRenewalCodes.RunRevoked, 0), (row.LastRenewalRunId, row.LastRenewalRunOutcome, row.RenewalFailureCount));
        Assert.Null(row.RenewalRunId);
        Assert.Null(row.LastRenewalErrorCode);
        Assert.Equal(BotAccountRunReportOutcome.Unauthorized, await Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30)))));
    }

    // The swap waits for an open FOR SHARE send transaction of the worker (plan 2.5a (c), at most 20 s) and applies
    // afterwards.
    [Fact]
    public async Task Swap_WaitsForAnOpenForShareSendTransaction_AndAppliesAfterwards()
    {
        await SeedDueAsync();
        var run = await Sut().TickAsync(Hash, Tick());

        await using var sender = CreateDb();
        Task<BotAccountRunReportOutcome> swap;
        await using (var transaction = await sender.Database.BeginTransactionAsync())
        {
            await sender.Database.ExecuteSqlRawAsync("""SELECT 1 FROM "BotAccountCredentials" WHERE "Id" = 1 FOR SHARE""");
            swap = Task.Run(() => Sut().ReportRunAsync(Hash, run.RunId!.Value, Report(Jwt(Now.AddDays(30)))));
            await Task.Delay(500);
            Assert.False(swap.IsCompleted);
            Assert.Equal(3, (await LoadAsync()).CredentialVersion);
            await transaction.CommitAsync();
        }

        Assert.Equal(BotAccountRunReportOutcome.Acknowledged, await swap);
        Assert.Equal(4, (await LoadAsync()).CredentialVersion);
    }

    // Plan T16: no route and no body of the machine route changes KillSwitch, IdentityVersion, RunnerEpoch or the bot id.
    [Fact]
    public async Task TheMachineRoute_NeverChangesKillSwitchIdentityVersionRunnerEpochOrBotId()
    {
        await SeedDueAsync();
        var start = await LoadAsync();
        var watched = (start.KillSwitch, start.KillSwitchVersion, start.IdentityVersion, start.RunnerEpoch, start.BotSevenTvUserId);

        var first = await Sut().TickAsync(Hash, Tick());
        await Sut().ReportRunAsync(Hash, first.RunId!.Value, Report(Jwt(Now.AddDays(30), subject: "01SOMEONEELSE")));
        await Sut().ReportRunAsync(Hash, Guid.NewGuid(), Report(Jwt(Now.AddDays(30))));
        await Sut().RequestRenewalAsync(Actor);
        _clock.Advance(TimeSpan.FromHours(2));
        var second = await Sut().TickAsync(Hash, new BotAccountTick(TwitchSessionStates.Valid, Now.AddDays(3)));
        await Sut().ReportRunAsync(Hash, second.RunId!.Value, new BotAccountRunReport(Jwt(Now.AddDays(30)), null, TwitchSessionStates.Lost, null));
        await Sut().TickAsync(Hash, new BotAccountTick(TwitchSessionStates.Malformed, null));

        var end = await LoadAsync();
        Assert.Equal(watched, (end.KillSwitch, end.KillSwitchVersion, end.IdentityVersion, end.RunnerEpoch, end.BotSevenTvUserId));
        Assert.Equal(4, end.CredentialVersion);
    }

    // ------------------------------------------------------------------------------------ machine secret

    [Fact]
    public async Task SetSecret_StoresOnlyTheHash_AuditsWithoutAValue_AndUpdatesTheHolder()
    {
        var secret = BotAccountRenewerSecretTests.NewSecret();

        Assert.Equal(BotAccountRenewerSecretSetOutcome.Set, await Sut().SetRenewerSecretAsync(secret, Actor));

        var row = await LoadAsync();
        Assert.Equal((BotAccountRenewerSecret.HashHex(secret), Now), (row.RenewerSecretHash, row.RenewerSecretSetAtUtc!.Value));
        var entry = Assert.Single(await AuditAsync());
        Assert.Equal((AuditActions.BotAccountRenewerSecretSet, (string?)null), (entry.Action, entry.DetailsJson));
        Assert.True(_holder.Matches(BotAccountRenewerSecret.Hash(secret)));

        // Rotation: the previous secret stops working at once, in the holder and under the lock.
        var rotated = BotAccountRenewerSecretTests.NewSecret();
        await Sut().SetRenewerSecretAsync(rotated, Actor);
        Assert.False(_holder.Matches(BotAccountRenewerSecret.Hash(secret)));
        Assert.True(_holder.Matches(BotAccountRenewerSecret.Hash(rotated)));
        Assert.Equal(BotAccountTickKind.Unauthorized, (await Sut().TickAsync(BotAccountRenewerSecret.Hash(secret), Tick())).Kind);

        await using var db = CreateDb();
        var everything = string.Join('|', (await db.AuditLogEntries.AsNoTracking().ToListAsync()).Select(e => e.DetailsJson));
        Assert.DoesNotContain(secret, everything, StringComparison.Ordinal);
        Assert.DoesNotContain(rotated, everything, StringComparison.Ordinal);
    }

    // Two rotations close together: the first commits and is held after its commit, before it publishes; the second then
    // commits too. The holder must end with the hash committed last, never the older one (which would answer the current
    // secret with 401 before the check under the lock).
    [Fact]
    public async Task TwoConcurrentRotations_LeaveTheHolderEqualToTheCommittedHash()
    {
        var first = BotAccountRenewerSecretTests.NewSecret();
        var second = BotAccountRenewerSecretTests.NewSecret();
        var pause = new PauseAfterCommit();

        var firstRotation = Task.Run(() => Sut(pause).SetRenewerSecretAsync(first, Actor));
        await pause.Committed.Task.WaitAsync(TimeSpan.FromSeconds(10));

        // The first rotation is committed but has not published: its writer section must still be held, so a second
        // rotation cannot commit and publish in between. An already cancelled token takes a free gate (fast path) and
        // throws on a held one; no timing involved. Without the gate this probe enters and the test fails.
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => _holder.EnterWriterAsync(new CancellationToken(canceled: true)));

        var secondRotation = Task.Run(() => Sut().SetRenewerSecretAsync(second, Actor));
        pause.Release.SetResult();
        await Task.WhenAll(firstRotation, secondRotation);

        var committed = (await LoadAsync()).RenewerSecretHash;
        Assert.Equal(BotAccountRenewerSecret.HashHex(second), committed);
        Assert.True(_holder.Matches(BotAccountRenewerSecret.Hash(second)));
        Assert.False(_holder.Matches(BotAccountRenewerSecret.Hash(first)));
    }

    [Theory]
    [InlineData("malformed")]
    [InlineData("switchOff")]
    public async Task SetSecret_Refused_WritesNothing(string why)
    {
        var outcome = why == "malformed"
            ? await Sut().SetRenewerSecretAsync("too-short", Actor)
            : await Sut(renewal: false).SetRenewerSecretAsync(BotAccountRenewerSecretTests.NewSecret(), Actor);

        Assert.Equal(why == "malformed" ? BotAccountRenewerSecretSetOutcome.Malformed : BotAccountRenewerSecretSetOutcome.Disabled, outcome);
        Assert.Null(await TryLoadAsync());
        Assert.Empty(await AuditAsync());
    }

    [Fact]
    public async Task DeleteSecret_ClearsHashAndTime_Audits_ClearsTheHolder_AndIsIdempotent()
    {
        await SeedDueAsync();
        _holder.Set(BotAccountRenewerSecret.HashHex(_secret));

        Assert.True(await Sut(renewal: false).DeleteRenewerSecretAsync(Actor));
        Assert.False(await Sut().DeleteRenewerSecretAsync(Actor));

        var row = await LoadAsync();
        Assert.Null(row.RenewerSecretHash);
        Assert.Null(row.RenewerSecretSetAtUtc);
        Assert.False(_holder.Matches(Hash));
        Assert.Equal([AuditActions.BotAccountRenewerSecretDelete], (await AuditAsync()).Select(e => e.Action));
    }

    [Fact]
    public async Task RefreshSecretHolder_LoadsTheStoredHash()
    {
        await SeedDueAsync();

        await Sut().RefreshSecretHolderAsync();

        Assert.True(_holder.Matches(Hash));
    }

    // ------------------------------------------------------------------------------------ helpers

    private static readonly string OldToken = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvbGQiLCJleHAiOjE4OTM0NTYwMDB9.c2lnbmF0dXJl";

    private AppDbContext CreateDb() => fixture.CreateDbContext(DatabaseName);

    private BotAccountOptions Options(bool renewal = true) =>
        new() { Enabled = true, Renewal = { Enabled = renewal, LeadDays = 21, SilenceAlertHours = 26 } };

    private BotAccountRenewalService Sut(bool renewal = true) => Sut(CreateDb(), renewal);

    private BotAccountRenewalService Sut(PauseAfterCommit pause) => Sut(fixture.CreateDbContext(DatabaseName, pause));

    private BotAccountRenewalService Sut(AppDbContext db, bool renewal = true) =>
        new(
            db,
            _sealer,
            Options(renewal),
            new WishOptions { Enabled = true },
            _holder,
            _publisher,
            _clock,
            NullLogger<BotAccountRenewalService>.Instance);

    private BotAccountService Admin() =>
        new(CreateDb(), _sealer, Options(), new WishOptions { Enabled = true }, _publisher, _clock, NullLogger<BotAccountService>.Instance);

    private BotAccountTick Tick() => new(TwitchSessionStates.Valid, Now.AddDays(150));

    private BotAccountRunReport Report(string token) => new(token, null, TwitchSessionStates.Valid, Now.AddDays(150));

    // A row due for renewal: valid, bound to Bot, 10 days left, the current key, the secret set a day ago.
    private async Task SeedDueAsync(Action<BotAccountCredential>? adjust = null)
    {
        var row = new BotAccountCredential
        {
            SealedToken = _sealer.Seal(OldToken),
            ExpiresAtUtc = Now.AddDays(10),
            SetAtUtc = Now.AddDays(-20),
            Status = BotAccountStatus.Valid,
            BotSevenTvUserId = Bot,
            LastVerifiedAtUtc = Now.AddHours(-1),
            KillSwitchVersion = 1,
            CredentialVersion = 3,
            IdentityVersion = 2,
            RunnerEpoch = 9,
            LastVerifiedCredentialVersion = 3,
            TokenKeyFingerprint = _sealer.KeyFingerprint,
            RenewerSecretHash = BotAccountRenewerSecret.HashHex(_secret),
            RenewerSecretSetAtUtc = Now.AddDays(-1),
        };
        adjust?.Invoke(row);
        await using var db = CreateDb();
        db.BotAccountCredentials.Add(row);
        await db.SaveChangesAsync();
    }

    private async Task ExecuteAsync(string sql)
    {
        await using var db = CreateDb();
        await db.Database.ExecuteSqlRawAsync(sql);
    }

    private async Task<BotAccountCredential?> TryLoadAsync()
    {
        await using var db = CreateDb();
        return await db.BotAccountCredentials.AsNoTracking().SingleOrDefaultAsync();
    }

    private async Task<BotAccountCredential> LoadAsync() => await TryLoadAsync() ?? throw new InvalidOperationException("No row.");

    private async Task<List<AuditLogEntry>> AuditAsync()
    {
        await using var db = CreateDb();
        return await db.AuditLogEntries.AsNoTracking().OrderBy(e => e.Id).ToListAsync();
    }

    private static string? Open(string? seal)
    {
        using var opener = new RsaBotAccountTokenOpener(BotAccountTokenKeys.ImportPrivateKey(BotAccountTestKeys.PrivateKey));
        return opener.TryOpen(seal);
    }

    private string Jwt(DateTime expiresAt, string subject = Bot, DateTime? issuedAt = null)
    {
        var exp = new DateTimeOffset(expiresAt).ToUnixTimeSeconds();
        var iat = new DateTimeOffset(issuedAt ?? Now).ToUnixTimeSeconds();
        return $"{B64("""{"alg":"HS256","typ":"JWT"}""")}.{B64($$"""{"sub":"{{subject}}","iat":{{iat}},"exp":{{exp}}}""")}.c2lnbmF0dXJl";
    }

    private static string B64(string json) =>
        Convert.ToBase64String(Encoding.UTF8.GetBytes(json)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    // Holds the first committed transaction of its context right after the commit (row lock released) until released.
    private sealed class PauseAfterCommit : DbTransactionInterceptor
    {
        public TaskCompletionSource Committed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default)
        {
            Committed.TrySetResult();
            await Release.Task;
        }
    }
}
