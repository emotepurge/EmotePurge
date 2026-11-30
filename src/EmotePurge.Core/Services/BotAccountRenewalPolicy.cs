using EmotePurge.Core.Entities;

namespace EmotePurge.Core.Services;

/// <summary>
/// The pure decisions of the automatic token renewal (plan #487 2.13, spec 18.4, 18.7): whether the three switches are
/// on, whether a run is due, the lease, the back-off, the fence of a result, the swap's preconditions and the alarm
/// reasons, each from the one credential row, the options and <c>now</c>. No I/O and no clock of its own; the renewal
/// service and the alarm endpoint book and answer what these say.
/// </summary>
public static class BotAccountRenewalPolicy
{
    /// <summary>A claimed run may report its result for this long after it started (spec 18.4).</summary>
    public static readonly TimeSpan Lease = TimeSpan.FromMinutes(5);

    /// <summary>The shortest and the longest lifetime (<c>exp − iat</c>) a renewed JWT may have (spec 18.4: 29 to 31 days).</summary>
    public static readonly TimeSpan MinTokenLifetime = TimeSpan.FromDays(29);

    public static readonly TimeSpan MaxTokenLifetime = TimeSpan.FromDays(31);

    /// <summary>Alarm "token expires" below this much time to <c>exp</c>.</summary>
    public static readonly TimeSpan TokenExpiryAlert = TimeSpan.FromDays(3);

    /// <summary>Alarm "token unverified" once a credential version stays unverified for longer than this after it was set.</summary>
    public static readonly TimeSpan UnverifiedAlertAfter = TimeSpan.FromMinutes(15);

    /// <summary>Dead man's switch: a due renewal without a success for longer than this alarms.</summary>
    public static readonly TimeSpan OverdueAlertAfter = TimeSpan.FromHours(24);

    /// <summary>Alarm "Twitch session ends" below this much time to the reported session expiry.</summary>
    public static readonly TimeSpan TwitchSessionEndingAlert = TimeSpan.FromDays(30);

    /// <summary>Transient failures in a row that alarm (spec 18.7).</summary>
    public const int TransientFailuresBeforeAlert = 3;

    // Back-off after the n-th failed (pre-booked) attempt: 1, 2, 4, 8, then every 12 hours (spec 18.4).
    private static readonly TimeSpan[] Backoff =
    [
        TimeSpan.FromHours(1), TimeSpan.FromHours(2), TimeSpan.FromHours(4), TimeSpan.FromHours(8), TimeSpan.FromHours(12),
    ];

    /// <summary>
    /// The machine route, the claim and the renewal admin routes need all three switches (spec 18.5): <c>Wishes:Enabled</c>
    /// (today the bot account's only use), <c>BotAccount:Enabled</c> and <c>BotAccount:Renewal:Enabled</c>.
    /// </summary>
    public static bool SwitchesOn(bool wishesEnabled, BotAccountOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        return wishesEnabled && options.Enabled && options.Renewal.Enabled;
    }

    /// <summary>A run is claimed and not closed yet, whether or not its lease still runs.</summary>
    public static bool HasOpenRun(BotAccountCredential row) => row.RenewalRunId is not null;

    /// <summary>A claimed run whose lease still runs: <c>now &lt; RenewalRunStartedAtUtc + 5 min</c>.</summary>
    public static bool IsLeaseRunning(BotAccountCredential row, DateTime now) =>
        row.RenewalRunId is not null && row.RenewalRunStartedAtUtc is { } started && now < started + Lease;

    /// <summary>A claimed run whose lease has run out: the next tick closes it as <c>run_interrupted</c>.</summary>
    public static bool IsLeaseExpired(BotAccountCredential row, DateTime now) =>
        row.RenewalRunId is not null && !IsLeaseRunning(row, now);

    /// <summary>
    /// Whether the tick that reported <paramref name="reportedSessionState"/> gets a run (spec 18.4): kill switch off, bot
    /// id known, status <c>valid</c> or <c>expired</c> (<c>invalid</c> never), either <c>exp − now ≤ LeadDays</c> or
    /// "renew now" pending, the next attempt reached, the reported session <c>valid</c>, and no run open. An open run with
    /// an expired lease must be closed before (the caller books <c>run_interrupted</c> first). The switches are the
    /// caller's: the machine route answers 404 before it gets here.
    /// </summary>
    public static bool IsDue(BotAccountCredential row, string? reportedSessionState, int leadDays, DateTime now)
    {
        ArgumentNullException.ThrowIfNull(row);
        if (row.KillSwitch
            || row.BotSevenTvUserId is null
            || row.Status is not (BotAccountStatus.Valid or BotAccountStatus.Expired)
            || reportedSessionState != TwitchSessionStates.Valid
            || HasOpenRun(row))
        {
            return false;
        }

        if (row.NextRenewalAttemptAtUtc is { } next && next > now)
        {
            return false;
        }

        var withinLead = row.ExpiresAtUtc is { } expires && expires - now <= TimeSpan.FromDays(leadDays);
        return withinLead || row.RenewalRequestedAtUtc is not null;
    }

    /// <summary>
    /// The wait before the next attempt after the <paramref name="failureCount"/>-th attempt in a row (the count after the
    /// claim's pre-booking, so 1 for the first): 1, 2, 4, 8, then 12 hours.
    /// </summary>
    public static TimeSpan BackoffAfter(int failureCount) =>
        Backoff[Math.Clamp(failureCount, 1, Backoff.Length) - 1];

    /// <summary>
    /// The fence of a result (spec 18.4, Revision 5 S5-2), under the row lock: it acts only for the open run's id while its
    /// lease runs. Otherwise it is without effect: a repeat of the last closed run is acknowledged (204, the receipt is
    /// already booked), anything else is stale (409).
    /// </summary>
    public static BotAccountRunResultDecision DecideResult(BotAccountCredential row, Guid runId, DateTime now)
    {
        ArgumentNullException.ThrowIfNull(row);
        if (row.RenewalRunId == runId && IsLeaseRunning(row, now))
        {
            return BotAccountRunResultDecision.Effective;
        }

        return row.LastRenewalRunId == runId ? BotAccountRunResultDecision.Repeat : BotAccountRunResultDecision.Stale;
    }

    /// <summary>
    /// The swap's preconditions (spec 18.4), checked after the fence: <c>null</c> when the token may be swapped in,
    /// otherwise the code to book. The row must still be the one the run was claimed for (credential and kill switch
    /// version unchanged, kill switch off, status <c>valid</c> or <c>expired</c>, bot id known), the JWT of form with
    /// <c>exp</c> 29 to 31 days after <c>iat</c>, in the future and after the stored expiry; all of that is
    /// <c>swap_rejected</c>. Then <c>sub</c> must be the bot id (<c>identity_mismatch</c>) and the stored key fingerprint
    /// the API's own (<c>key_mismatch</c>).
    /// </summary>
    public static string? RejectSwap(BotAccountCredential row, BotAccountJwtClaims? claims, string? ownKeyFingerprint, DateTime now)
    {
        ArgumentNullException.ThrowIfNull(row);
        if (row.CredentialVersion != row.RenewalRunCredentialVersion
            || row.KillSwitchVersion != row.RenewalRunKillSwitchVersion
            || row.KillSwitch
            || row.Status is not (BotAccountStatus.Valid or BotAccountStatus.Expired)
            || row.BotSevenTvUserId is null)
        {
            return BotAccountRenewalCodes.SwapRejected;
        }

        if (claims is null)
        {
            return BotAccountRenewalCodes.SwapRejected;
        }

        var lifetime = claims.ExpiresAtUtc - claims.IssuedAtUtc;
        if (lifetime < MinTokenLifetime || lifetime > MaxTokenLifetime
            || claims.ExpiresAtUtc <= now
            || (row.ExpiresAtUtc is { } stored && claims.ExpiresAtUtc <= stored))
        {
            return BotAccountRenewalCodes.SwapRejected;
        }

        if (!string.Equals(claims.Subject, row.BotSevenTvUserId, StringComparison.Ordinal))
        {
            return BotAccountRenewalCodes.IdentityMismatch;
        }

        if (ownKeyFingerprint is null || !string.Equals(row.TokenKeyFingerprint, ownKeyFingerprint, StringComparison.Ordinal))
        {
            return BotAccountRenewalCodes.KeyMismatch;
        }

        return null;
    }

    /// <summary>
    /// "Due since" of the dead man's switch (spec 18.7): the earlier of <c>ExpiresAtUtc − LeadDays</c> and
    /// <c>RenewalRequestedAtUtc</c>; <c>null</c> when neither is set.
    /// </summary>
    public static DateTime? DueSince(BotAccountCredential row, int leadDays)
    {
        ArgumentNullException.ThrowIfNull(row);
        DateTime? byLead = row.ExpiresAtUtc is { } expires ? expires - TimeSpan.FromDays(leadDays) : null;
        return (byLead, row.RenewalRequestedAtUtc) switch
        {
            ({ } lead, { } requested) => lead < requested ? lead : requested,
            ({ } lead, null) => lead,
            (null, { } requested) => requested,
            _ => null,
        };
    }

    /// <summary>
    /// The alarm line "renewal failed" (spec 18.7): the last closed run ended with a definite error, or with a transient
    /// one as the third failure in a row. The claim pre-books its attempt, so an open run is not counted yet.
    /// </summary>
    public static bool IsRenewalFailing(BotAccountCredential row)
    {
        ArgumentNullException.ThrowIfNull(row);
        if (row.LastRenewalErrorCode is not { } code)
        {
            return false;
        }

        if (BotAccountRenewalCodes.IsDefinite(code))
        {
            return true;
        }

        var closedFailures = row.RenewalFailureCount - (HasOpenRun(row) ? 1 : 0);
        return closedFailures >= TransientFailuresBeforeAlert;
    }

    /// <summary>
    /// Every alarm reason that holds (spec 18.7), in table order; empty means 200. A missing row, status <c>none</c> (the
    /// token was deleted on purpose) and a set kill switch (a deliberate emergency stop) never alarm. The lines from the
    /// dead man's switch on count only with <c>BotAccount:Renewal:Enabled</c>; the caller answers 404 while
    /// <c>BotAccount:Enabled</c> is off.
    /// </summary>
    public static IReadOnlyList<string> AlertReasons(BotAccountCredential? row, BotAccountOptions options, DateTime now)
    {
        ArgumentNullException.ThrowIfNull(options);
        if (row is null || row.Status == BotAccountStatus.None || row.KillSwitch)
        {
            return [];
        }

        var reasons = new List<string>();
        if (row.Status is BotAccountStatus.Invalid or BotAccountStatus.Expired
            || (row.ExpiresAtUtc is { } expires && expires - now < TokenExpiryAlert))
        {
            reasons.Add(BotAccountAlertReasons.TokenExpiring);
        }

        var unverified = row.Status == BotAccountStatus.Unverified || row.LastVerifiedCredentialVersion != row.CredentialVersion;
        if (unverified && (row.SetAtUtc is not { } setAt || now > setAt + UnverifiedAlertAfter))
        {
            reasons.Add(BotAccountAlertReasons.TokenUnverified);
        }

        if (!options.Renewal.Enabled)
        {
            return reasons;
        }

        if (DueSince(row, options.Renewal.LeadDays) is { } dueSince
            && now - dueSince > OverdueAlertAfter
            && !(row.LastRenewalSucceededAtUtc is { } succeeded && succeeded >= dueSince))
        {
            reasons.Add(BotAccountAlertReasons.RenewalOverdue);
        }

        if (IsRenewalFailing(row))
        {
            reasons.Add(BotAccountAlertReasons.RenewalFailed);
        }

        if (row.TwitchSessionState is TwitchSessionStates.Malformed or TwitchSessionStates.Lost
            || (row.TwitchSessionExpiresAtUtc is { } sessionEnds && sessionEnds - now < TwitchSessionEndingAlert))
        {
            reasons.Add(BotAccountAlertReasons.TwitchSessionEnding);
        }

        var silence = TimeSpan.FromHours(options.Renewal.SilenceAlertHours);
        var silent = row.RenewerSeenAtUtc is { } seen
            ? now - seen > silence
            : row.RenewerSecretSetAtUtc is { } secretSet && now - secretSet > silence;
        if (silent)
        {
            reasons.Add(BotAccountAlertReasons.RenewerSilent);
        }

        return reasons;
    }
}

/// <summary>What <see cref="BotAccountRenewalPolicy.DecideResult"/> says about a reported result.</summary>
public enum BotAccountRunResultDecision
{
    /// <summary>The open run's id within its lease: the result acts.</summary>
    Effective,

    /// <summary>The last closed run's id: a repeat after a lost answer, acknowledged with 204, nothing changes.</summary>
    Repeat,

    /// <summary>Any other id, or the open run's after its lease: without effect, 409.</summary>
    Stale,
}
