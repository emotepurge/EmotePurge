namespace EmotePurge.Core.Services;

/// <summary>
/// The language-neutral codes of the automatic token renewal (plan #487 2.13, spec 18.4): the error classes a run can end
/// with, the receipt of the last closed run (<c>LastRenewalRunOutcome</c>) and its classification. Field values for the
/// admin page and the machine route, not Api error codes. Errors are classified by positive markers only (spec 18.4); a
/// code is "definite" when it alarms at once and "transient" when only three in a row alarm (spec 18.7).
/// </summary>
public static class BotAccountRenewalCodes
{
    /// <summary>Receipt of a run that swapped the token.</summary>
    public const string Succeeded = "succeeded";

    /// <summary>Receipt of a run the setting or revoking of the renewer secret closed; counts for no alarm (spec 18.4).</summary>
    public const string RunRevoked = "run_revoked";

    // Definite: an immediate alarm.
    public const string TwitchLoginRequired = "twitch_login_required";
    public const string ConsentRequired = "consent_required";
    public const string ChallengeRequired = "challenge_required";

    /// <summary>The token belongs to another 7TV account (renewer check, or the API's swap check on <c>sub</c>).</summary>
    public const string IdentityMismatch = "identity_mismatch";

    /// <summary>The API's public token key changed since the token was set (swap check on the fingerprint).</summary>
    public const string KeyMismatch = "key_mismatch";

    // Transient: an alarm after three in a row.
    public const string NavigationTimeout = "navigation_timeout";
    public const string CallbackWithoutToken = "callback_without_token";
    public const string UnexpectedPage = "unexpected_page";
    public const string Unavailable = "unavailable";

    /// <summary>A claimed run without a result within its lease, closed by the next tick.</summary>
    public const string RunInterrupted = "run_interrupted";

    /// <summary>The swap's preconditions did not hold (a token write, the kill switch, a status change, the JWT itself).</summary>
    public const string SwapRejected = "swap_rejected";

    /// <summary>The codes that alarm at once.</summary>
    public static readonly IReadOnlySet<string> Definite = new HashSet<string>(StringComparer.Ordinal)
    {
        TwitchLoginRequired, ConsentRequired, ChallengeRequired, IdentityMismatch, KeyMismatch,
    };

    /// <summary>
    /// The error codes the renewer may report on <c>POST runs/{runId}</c>. The API's own outcomes
    /// (<see cref="KeyMismatch"/>, <see cref="SwapRejected"/>, <see cref="RunInterrupted"/>, <see cref="RunRevoked"/>)
    /// are not among them: a body carrying one is malformed.
    /// </summary>
    public static readonly IReadOnlySet<string> ReportableByRenewer = new HashSet<string>(StringComparer.Ordinal)
    {
        TwitchLoginRequired, ConsentRequired, ChallengeRequired, IdentityMismatch,
        NavigationTimeout, CallbackWithoutToken, UnexpectedPage, Unavailable,
    };

    public static bool IsDefinite(string? code) => code is not null && Definite.Contains(code);
}

/// <summary>
/// The reasons <c>GET /api/health/bot-account</c> answers 503 for and the admin page lists (spec 18.7). One reason per
/// table line; the endpoint itself never names them.
/// </summary>
public static class BotAccountAlertReasons
{
    /// <summary>The 7TV JWT expires within three days, or the token is <c>invalid</c> or <c>expired</c>.</summary>
    public const string TokenExpiring = "token_expiring";

    /// <summary>The current credential version is not verified by the worker, more than 15 minutes after it was set.</summary>
    public const string TokenUnverified = "token_unverified";

    /// <summary>Dead man's switch: a renewal is due for more than 24 hours without a success.</summary>
    public const string RenewalOverdue = "renewal_overdue";

    /// <summary>The last run ended with a definite error, or three transient ones ended in a row.</summary>
    public const string RenewalFailed = "renewal_failed";

    /// <summary>The reported Twitch session ends within 30 days, or the renewer reported it <c>malformed</c> or <c>lost</c>.</summary>
    public const string TwitchSessionEnding = "twitch_session_ending";

    /// <summary>No sign of life from the renewer for <c>BotAccount:Renewal:SilenceAlertHours</c>.</summary>
    public const string RenewerSilent = "renewer_silent";
}
