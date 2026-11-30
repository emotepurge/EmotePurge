using EmotePurge.Core.Entities;
using EmotePurge.Core.Services;
using Xunit;

namespace EmotePurge.Infrastructure.Tests.Unit;

// The pure decisions of the automatic renewal (#487, plan 2.13, spec 18.4, 18.7; T16): due, lease, back-off, the fence
// of a result, the swap's preconditions and every alarm line on its own starting state.
public class BotAccountRenewalPolicyTests
{
    private const string Bot = "01BOTID";
    private const string Fingerprint = "f1ngerprint";
    private const int LeadDays = 21;

    private static readonly DateTime Now = new(2026, 11, 28, 12, 0, 0, DateTimeKind.Utc);

    // ------------------------------------------------------------------------------------ switches

    [Theory]
    [InlineData(true, true, true, true)]
    [InlineData(false, true, true, false)]
    [InlineData(true, false, true, false)]
    [InlineData(true, true, false, false)]
    public void SwitchesOn_NeedsAllThree(bool wishes, bool botAccount, bool renewal, bool expected)
    {
        var options = new BotAccountOptions { Enabled = botAccount, Renewal = { Enabled = renewal } };

        Assert.Equal(expected, BotAccountRenewalPolicy.SwitchesOn(wishes, options));
    }

    // ------------------------------------------------------------------------------------ due

    // Edge case: due exactly at exp − LeadDays, not a tick earlier.
    [Fact]
    public void IsDue_ExactlyAtExpiryMinusLeadDays()
    {
        var row = DueRow();
        row.ExpiresAtUtc = Now.AddDays(LeadDays);
        Assert.True(BotAccountRenewalPolicy.IsDue(row, TwitchSessionStates.Valid, LeadDays, Now));

        row.ExpiresAtUtc = Now.AddDays(LeadDays).AddTicks(10);
        Assert.False(BotAccountRenewalPolicy.IsDue(row, TwitchSessionStates.Valid, LeadDays, Now));
    }

    // invalid is never renewed, expired is.
    [Theory]
    [InlineData(BotAccountStatus.Valid, true)]
    [InlineData(BotAccountStatus.Expired, true)]
    [InlineData(BotAccountStatus.Invalid, false)]
    [InlineData(BotAccountStatus.Unverified, false)]
    [InlineData(BotAccountStatus.None, false)]
    public void IsDue_OnlyFromValidOrExpired(string status, bool expected)
    {
        var row = DueRow();
        row.Status = status;

        Assert.Equal(expected, BotAccountRenewalPolicy.IsDue(row, TwitchSessionStates.Valid, LeadDays, Now));
    }

    [Theory]
    [InlineData(TwitchSessionStates.Malformed)]
    [InlineData(TwitchSessionStates.Lost)]
    [InlineData(null)]
    public void IsDue_NotWithoutAValidReportedSession(string? sessionState)
    {
        Assert.False(BotAccountRenewalPolicy.IsDue(DueRow(), sessionState, LeadDays, Now));
    }

    [Fact]
    public void IsDue_NotWithTheKillSwitch_WithoutBotId_BeforeTheNextAttempt_OrWithAnOpenRun()
    {
        var killSwitch = DueRow();
        killSwitch.KillSwitch = true;
        var noBot = DueRow();
        noBot.BotSevenTvUserId = null;
        var backingOff = DueRow();
        backingOff.NextRenewalAttemptAtUtc = Now.AddTicks(10);
        var open = DueRow();
        open.RenewalRunId = Guid.NewGuid();
        open.RenewalRunStartedAtUtc = Now.AddMinutes(-10);

        Assert.All(
            new[] { killSwitch, noBot, backingOff, open },
            row => Assert.False(BotAccountRenewalPolicy.IsDue(row, TwitchSessionStates.Valid, LeadDays, Now)));
    }

    [Fact]
    public void IsDue_RenewNow_OutsideTheLead_AndOnceTheNextAttemptIsReached()
    {
        var row = DueRow();
        row.ExpiresAtUtc = Now.AddDays(29);
        Assert.False(BotAccountRenewalPolicy.IsDue(row, TwitchSessionStates.Valid, LeadDays, Now));

        row.RenewalRequestedAtUtc = Now;
        row.NextRenewalAttemptAtUtc = Now;
        Assert.True(BotAccountRenewalPolicy.IsDue(row, TwitchSessionStates.Valid, LeadDays, Now));
    }

    // ------------------------------------------------------------------------------------ lease and back-off

    [Fact]
    public void Lease_RunsFiveMinutesFromTheStart()
    {
        var row = DueRow();
        row.RenewalRunId = Guid.NewGuid();
        row.RenewalRunStartedAtUtc = Now.AddMinutes(-5).AddTicks(10);
        Assert.True(BotAccountRenewalPolicy.IsLeaseRunning(row, Now));
        Assert.False(BotAccountRenewalPolicy.IsLeaseExpired(row, Now));

        row.RenewalRunStartedAtUtc = Now.AddMinutes(-5);
        Assert.False(BotAccountRenewalPolicy.IsLeaseRunning(row, Now));
        Assert.True(BotAccountRenewalPolicy.IsLeaseExpired(row, Now));
    }

    // Edge case: 1, 2, 4, 8, 12, 12 hours after the pre-booked attempt.
    [Fact]
    public void Backoff_1_2_4_8_ThenEvery12Hours()
    {
        Assert.Equal(
            new[] { 1d, 2, 4, 8, 12, 12, 12 },
            Enumerable.Range(1, 7).Select(n => BotAccountRenewalPolicy.BackoffAfter(n).TotalHours));
    }

    // ------------------------------------------------------------------------------------ fence of a result

    [Fact]
    public void DecideResult_EffectiveOnlyForTheOpenRunWithinItsLease()
    {
        var runId = Guid.NewGuid();
        var row = DueRow();
        row.RenewalRunId = runId;
        row.RenewalRunStartedAtUtc = Now.AddMinutes(-1);

        Assert.Equal(BotAccountRunResultDecision.Effective, BotAccountRenewalPolicy.DecideResult(row, runId, Now));
        Assert.Equal(BotAccountRunResultDecision.Stale, BotAccountRenewalPolicy.DecideResult(row, Guid.NewGuid(), Now));

        // Revision 5 S5-2: after the lease, before the next tick, the same id is stale.
        Assert.Equal(BotAccountRunResultDecision.Stale, BotAccountRenewalPolicy.DecideResult(row, runId, Now.AddMinutes(4)));
    }

    [Fact]
    public void DecideResult_TheLastClosedRunIsARepeat()
    {
        var runId = Guid.NewGuid();
        var row = DueRow();
        row.LastRenewalRunId = runId;
        row.LastRenewalRunOutcome = BotAccountRenewalCodes.Succeeded;

        Assert.Equal(BotAccountRunResultDecision.Repeat, BotAccountRenewalPolicy.DecideResult(row, runId, Now));
    }

    // ------------------------------------------------------------------------------------ swap preconditions

    [Fact]
    public void RejectSwap_AcceptsAFreshTokenOfTheSameAccountAndKey()
    {
        Assert.Null(BotAccountRenewalPolicy.RejectSwap(ClaimedRow(), Claims(), Fingerprint, Now));
    }

    public static TheoryData<string> StateChanges => new()
    {
        "credentialVersion", "killSwitchVersion", "killSwitch", "invalid", "none", "noBot",
    };

    // A token write, the kill switch (on, or on and off again), a 401 meanwhile: swap_rejected.
    [Theory]
    [MemberData(nameof(StateChanges))]
    public void RejectSwap_AfterAStateChange_IsSwapRejected(string change)
    {
        var row = ClaimedRow();
        switch (change)
        {
            case "credentialVersion": row.CredentialVersion++; break;
            case "killSwitchVersion": row.KillSwitchVersion += 2; break;
            case "killSwitch": row.KillSwitch = true; row.KillSwitchVersion++; break;
            case "invalid": row.Status = BotAccountStatus.Invalid; break;
            case "none": row.Status = BotAccountStatus.None; break;
            case "noBot": row.BotSevenTvUserId = null; break;
        }

        Assert.Equal(BotAccountRenewalCodes.SwapRejected, BotAccountRenewalPolicy.RejectSwap(row, Claims(), Fingerprint, Now));
    }

    [Theory]
    [InlineData(28.9)]
    [InlineData(31.1)]
    public void RejectSwap_LifetimeOutside29To31Days_IsSwapRejected(double days)
    {
        var claims = Claims() with { IssuedAtUtc = Now, ExpiresAtUtc = Now.AddDays(days) };

        Assert.Equal(BotAccountRenewalCodes.SwapRejected, BotAccountRenewalPolicy.RejectSwap(ClaimedRow(), claims, Fingerprint, Now));
    }

    // Edge case: exp not later than the stored one.
    [Fact]
    public void RejectSwap_ExpiryNotLaterThanTheStoredOne_OrNotInTheFuture_OrNoClaims_IsSwapRejected()
    {
        var row = ClaimedRow();
        var notLater = Claims() with { IssuedAtUtc = row.ExpiresAtUtc!.Value.AddDays(-30), ExpiresAtUtc = row.ExpiresAtUtc.Value };
        var past = Claims() with { IssuedAtUtc = Now.AddDays(-31), ExpiresAtUtc = Now.AddDays(-1) };
        row.ExpiresAtUtc = Now.AddDays(-2);

        Assert.Equal(BotAccountRenewalCodes.SwapRejected, BotAccountRenewalPolicy.RejectSwap(ClaimedRow(), notLater, Fingerprint, Now));
        Assert.Equal(BotAccountRenewalCodes.SwapRejected, BotAccountRenewalPolicy.RejectSwap(row, past, Fingerprint, Now));
        Assert.Equal(BotAccountRenewalCodes.SwapRejected, BotAccountRenewalPolicy.RejectSwap(ClaimedRow(), null, Fingerprint, Now));
    }

    [Fact]
    public void RejectSwap_AnotherSubject_IsIdentityMismatch()
    {
        Assert.Equal(
            BotAccountRenewalCodes.IdentityMismatch,
            BotAccountRenewalPolicy.RejectSwap(ClaimedRow(), Claims() with { Subject = "01OTHER" }, Fingerprint, Now));
    }

    [Fact]
    public void RejectSwap_AnotherKeyFingerprint_IsKeyMismatch()
    {
        Assert.Equal(BotAccountRenewalCodes.KeyMismatch, BotAccountRenewalPolicy.RejectSwap(ClaimedRow(), Claims(), "other", Now));
        Assert.Equal(BotAccountRenewalCodes.KeyMismatch, BotAccountRenewalPolicy.RejectSwap(ClaimedRow(), Claims(), null, Now));
    }

    // ------------------------------------------------------------------------------------ renewal failing

    [Fact]
    public void IsRenewalFailing_ADefiniteErrorAtOnce_TransientOnlyAsTheThirdInARow()
    {
        var row = DueRow();
        row.LastRenewalErrorCode = BotAccountRenewalCodes.ConsentRequired;
        row.RenewalFailureCount = 1;
        Assert.True(BotAccountRenewalPolicy.IsRenewalFailing(row));

        row.LastRenewalErrorCode = BotAccountRenewalCodes.NavigationTimeout;
        row.RenewalFailureCount = 2;
        Assert.False(BotAccountRenewalPolicy.IsRenewalFailing(row));

        row.RenewalFailureCount = 3;
        Assert.True(BotAccountRenewalPolicy.IsRenewalFailing(row));

        // The open run's attempt is pre-booked but has not failed yet.
        row.RenewalRunId = Guid.NewGuid();
        Assert.False(BotAccountRenewalPolicy.IsRenewalFailing(row));
    }

    // ------------------------------------------------------------------------------------ alarm reasons (spec 18.7)

    [Fact]
    public void AlertReasons_AHealthyRow_HasNone()
    {
        Assert.Empty(BotAccountRenewalPolicy.AlertReasons(HealthyRow(), Options(), Now));
    }

    [Fact]
    public void AlertReasons_NoneMissingRowAndKillSwitch_NeverAlarm()
    {
        var none = AlarmingRow();
        none.Status = BotAccountStatus.None;
        var killSwitch = AlarmingRow();
        killSwitch.KillSwitch = true;

        Assert.Empty(BotAccountRenewalPolicy.AlertReasons(null, Options(), Now));
        Assert.Empty(BotAccountRenewalPolicy.AlertReasons(none, Options(), Now));
        Assert.Empty(BotAccountRenewalPolicy.AlertReasons(killSwitch, Options(), Now));
        Assert.Equal(6, BotAccountRenewalPolicy.AlertReasons(AlarmingRow(), Options(), Now).Count);
    }

    public static TheoryData<string, string> SingleAlarms => new()
    {
        { "expiresIn3Days", BotAccountAlertReasons.TokenExpiring },
        { "invalid", BotAccountAlertReasons.TokenExpiring },
        { "expired", BotAccountAlertReasons.TokenExpiring },
        { "unverified16Min", BotAccountAlertReasons.TokenUnverified },
        { "swappedNotVerified16Min", BotAccountAlertReasons.TokenUnverified },
        { "overdue", BotAccountAlertReasons.RenewalOverdue },
        { "requestedOverdue", BotAccountAlertReasons.RenewalOverdue },
        { "definiteError", BotAccountAlertReasons.RenewalFailed },
        { "threeTransient", BotAccountAlertReasons.RenewalFailed },
        { "sessionEnds", BotAccountAlertReasons.TwitchSessionEnding },
        { "sessionMalformed", BotAccountAlertReasons.TwitchSessionEnding },
        { "sessionLost", BotAccountAlertReasons.TwitchSessionEnding },
        { "silent", BotAccountAlertReasons.RenewerSilent },
        { "neverSeenAfterSecret", BotAccountAlertReasons.RenewerSilent },
    };

    // Edge case: every alarm line on its own starting state.
    [Theory]
    [MemberData(nameof(SingleAlarms))]
    public void AlertReasons_EachLineOnItsOwn(string state, string expected)
    {
        var row = HealthyRow();
        switch (state)
        {
            case "expiresIn3Days":
                row.ExpiresAtUtc = Now.AddDays(3).AddTicks(-10);
                row.LastRenewalSucceededAtUtc = Now; // the overdue line stays quiet
                row.RenewalRequestedAtUtc = null;
                break;
            case "invalid": row.Status = BotAccountStatus.Invalid; break;
            case "expired": row.Status = BotAccountStatus.Expired; break;
            case "unverified16Min": row.Status = BotAccountStatus.Unverified; row.SetAtUtc = Now.AddMinutes(-16); break;
            case "swappedNotVerified16Min": row.CredentialVersion++; row.SetAtUtc = Now.AddMinutes(-16); break;
            case "overdue": row.ExpiresAtUtc = Now.AddDays(LeadDays).AddHours(-25); break;
            case "requestedOverdue": row.RenewalRequestedAtUtc = Now.AddHours(-25); break;
            case "definiteError": row.LastRenewalErrorCode = BotAccountRenewalCodes.TwitchLoginRequired; row.RenewalFailureCount = 1; break;
            case "threeTransient": row.LastRenewalErrorCode = BotAccountRenewalCodes.Unavailable; row.RenewalFailureCount = 3; break;
            case "sessionEnds": row.TwitchSessionExpiresAtUtc = Now.AddDays(30).AddTicks(-10); break;
            case "sessionMalformed": row.TwitchSessionState = TwitchSessionStates.Malformed; break;
            case "sessionLost": row.TwitchSessionState = TwitchSessionStates.Lost; break;
            case "silent": row.RenewerSeenAtUtc = Now.AddHours(-26).AddTicks(-10); break;
            case "neverSeenAfterSecret": row.RenewerSeenAtUtc = null; row.RenewerSecretSetAtUtc = Now.AddHours(-26).AddTicks(-10); break;
        }

        Assert.Equal([expected], BotAccountRenewalPolicy.AlertReasons(row, Options(), Now));
    }

    [Fact]
    public void AlertReasons_BoundariesStayQuiet()
    {
        var row = HealthyRow();
        row.ExpiresAtUtc = Now.AddDays(LeadDays).AddHours(-24); // due exactly 24 h: not "over 24 h"
        row.Status = BotAccountStatus.Unverified;
        row.SetAtUtc = Now.AddMinutes(-15); // exactly 15 min: not "longer than"
        row.RenewerSeenAtUtc = Now.AddHours(-26);
        row.TwitchSessionExpiresAtUtc = Now.AddDays(30);

        Assert.Empty(BotAccountRenewalPolicy.AlertReasons(row, Options(), Now));
    }

    // The start deadline of the sign of life runs from RenewerSecretSetAtUtc; without a secret there is none.
    [Fact]
    public void AlertReasons_NeverSeen_WithoutASecret_IsNotSilent_AndWithinTheDeadlineNeither()
    {
        var row = HealthyRow();
        row.RenewerSeenAtUtc = null;
        row.RenewerSecretSetAtUtc = null;
        Assert.Empty(BotAccountRenewalPolicy.AlertReasons(row, Options(), Now));

        row.RenewerSecretSetAtUtc = Now.AddHours(-25);
        Assert.Empty(BotAccountRenewalPolicy.AlertReasons(row, Options(), Now));
    }

    // Lines from the dead man's switch on count only with BotAccount:Renewal:Enabled.
    [Fact]
    public void AlertReasons_RenewalLines_OnlyWithTheRenewalSwitch()
    {
        var options = Options();
        options.Renewal.Enabled = false;

        Assert.Equal(
            [BotAccountAlertReasons.TokenExpiring, BotAccountAlertReasons.TokenUnverified],
            BotAccountRenewalPolicy.AlertReasons(AlarmingRow(), options, Now));
    }

    // A swap leaves LastVerifiedAtUtc empty; the gate stays open until the worker verified the new version (S5-9).
    [Fact]
    public void AlertReasons_AfterASwap_UnverifiedUntilTheWorkerVerifiedTheNewVersion()
    {
        var row = HealthyRow();
        row.CredentialVersion = 8;
        row.LastVerifiedCredentialVersion = 7;
        row.SetAtUtc = Now.AddMinutes(-20);
        Assert.Equal([BotAccountAlertReasons.TokenUnverified], BotAccountRenewalPolicy.AlertReasons(row, Options(), Now));

        row.LastVerifiedCredentialVersion = 8;
        Assert.Empty(BotAccountRenewalPolicy.AlertReasons(row, Options(), Now));
    }

    [Fact]
    public void DueSince_IsTheEarlierOfLeadAndRequest()
    {
        var row = HealthyRow();
        row.ExpiresAtUtc = Now.AddDays(30);
        row.RenewalRequestedAtUtc = Now.AddDays(-1);
        Assert.Equal(Now.AddDays(-1), BotAccountRenewalPolicy.DueSince(row, LeadDays));

        row.RenewalRequestedAtUtc = Now.AddDays(10);
        Assert.Equal(Now.AddDays(9), BotAccountRenewalPolicy.DueSince(row, LeadDays));

        row.ExpiresAtUtc = null;
        row.RenewalRequestedAtUtc = null;
        Assert.Null(BotAccountRenewalPolicy.DueSince(row, LeadDays));
    }

    // ------------------------------------------------------------------------------------ helpers

    private static BotAccountOptions Options() =>
        new() { Enabled = true, Renewal = { Enabled = true, LeadDays = LeadDays, SilenceAlertHours = 26 } };

    private static BotAccountCredential DueRow() => new()
    {
        Status = BotAccountStatus.Valid,
        BotSevenTvUserId = Bot,
        ExpiresAtUtc = Now.AddDays(10),
        CredentialVersion = 3,
        KillSwitchVersion = 2,
        TokenKeyFingerprint = Fingerprint,
    };

    private static BotAccountCredential ClaimedRow()
    {
        var row = DueRow();
        row.RenewalRunId = Guid.NewGuid();
        row.RenewalRunStartedAtUtc = Now.AddMinutes(-1);
        row.RenewalRunCredentialVersion = row.CredentialVersion;
        row.RenewalRunKillSwitchVersion = row.KillSwitchVersion;
        return row;
    }

    private static BotAccountJwtClaims Claims() => new(Now.AddDays(30), Now, Bot);

    private static BotAccountCredential HealthyRow() => new()
    {
        Status = BotAccountStatus.Valid,
        BotSevenTvUserId = Bot,
        ExpiresAtUtc = Now.AddDays(25),
        SetAtUtc = Now.AddDays(-5),
        CredentialVersion = 4,
        LastVerifiedCredentialVersion = 4,
        LastRenewalSucceededAtUtc = Now.AddDays(-5),
        TwitchSessionState = TwitchSessionStates.Valid,
        TwitchSessionExpiresAtUtc = Now.AddDays(120),
        RenewerSeenAtUtc = Now.AddMinutes(-3),
        RenewerSecretSetAtUtc = Now.AddDays(-40),
    };

    private static BotAccountCredential AlarmingRow()
    {
        var row = HealthyRow();
        row.Status = BotAccountStatus.Unverified;
        row.SetAtUtc = Now.AddHours(-1);
        row.ExpiresAtUtc = Now.AddDays(1);
        row.LastRenewalSucceededAtUtc = null;
        row.LastRenewalErrorCode = BotAccountRenewalCodes.ConsentRequired;
        row.RenewalFailureCount = 1;
        row.TwitchSessionState = TwitchSessionStates.Lost;
        row.RenewerSeenAtUtc = Now.AddDays(-2);
        return row;
    }
}
