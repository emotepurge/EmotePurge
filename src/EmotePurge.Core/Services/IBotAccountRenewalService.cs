namespace EmotePurge.Core.Services;

/// <summary>
/// The API half of the automatic token renewal (plan #487 2.13, spec 18.4, 18.5): the renewer's sign of life and claim
/// (<c>tick</c>), its result and the swap, "renew now", and setting and revoking the machine secret. Api only, next to
/// the sealer the swap needs.
/// <para>
/// Every write is one transaction on the one credential row, locked <c>FOR UPDATE</c>; the row is the only lock, there
/// is no advisory lock (nobody outside the API writes these columns). A send transaction of the worker that holds the
/// row <c>FOR SHARE</c> is waited for (at most 20 s), like <c>PUT /token</c> does. <c>tick</c> and the result compare the
/// presented secret's hash with <c>RenewerSecretHash</c> again under that lock (Revision 5, S5-4), so a rotation or
/// revocation also hits a request that already passed the filter and waits for the lock. Nothing here ever returns or
/// logs the token, the seal or the secret.
/// </para>
/// </summary>
public interface IBotAccountRenewalService
{
    /// <summary>
    /// Loads <c>RenewerSecretHash</c> into the API's in-process holder that the rate-limit partitioner and the renewer
    /// filter read. Called once at start while the three switches are on; every set and revoke updates the holder
    /// itself.
    /// </summary>
    Task RefreshSecretHolderAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// <c>POST tick</c>: books the sign of life (<c>RenewerSeenAtUtc</c>, the reported session state and expiry), closes
    /// an open run whose lease ran out as <c>run_interrupted</c>, and claims a run when one is due
    /// (<see cref="BotAccountRenewalPolicy.IsDue"/>): new run id, the versions it is claimed for, the attempt pre-booked
    /// (<c>RenewalFailureCount + 1</c>, next attempt after the back-off). Two ticks at once meet at the row lock, so only
    /// one gets the run.
    /// </summary>
    Task<BotAccountTickResult> TickAsync(byte[] presentedSecretHash, BotAccountTick tick, CancellationToken cancellationToken = default);

    /// <summary>
    /// <c>POST runs/{runId}</c>: the fence first (<see cref="BotAccountRenewalPolicy.DecideResult"/>), then either the
    /// swap (<see cref="BotAccountRenewalPolicy.RejectSwap"/>; seal, <c>CredentialVersion + 1</c>, audit
    /// <c>botAccount.renewed</c>, nudge) or a failure booking. Either way the run is closed with its receipt and the
    /// reported session state and expiry are booked in the same commit.
    /// </summary>
    Task<BotAccountRunReportOutcome> ReportRunAsync(
        byte[] presentedSecretHash, Guid runId, BotAccountRunReport report, CancellationToken cancellationToken = default);

    /// <summary>
    /// "Renew now": <c>RenewalRequestedAtUtc</c> and <c>NextRenewalAttemptAtUtc</c> = now, audit
    /// <c>botAccount.renewRequested</c>. <c>false</c> (nothing written) unless all three switches are on.
    /// </summary>
    Task<bool> RequestRenewalAsync(AuditActor actor, CancellationToken cancellationToken = default);

    /// <summary>
    /// Stores the hash of a well-formed secret (<see cref="BotAccountRenewerSecret.IsWellFormed"/>) and
    /// <c>RenewerSecretSetAtUtc</c>, closes an open run as <c>run_revoked</c>, audit <c>botAccount.renewerSecretSet</c>
    /// without a value, then updates the holder. A rotation: the previous secret stops working at once.
    /// </summary>
    Task<BotAccountRenewerSecretSetOutcome> SetRenewerSecretAsync(string? secret, AuditActor actor, CancellationToken cancellationToken = default);

    /// <summary>
    /// Revokes the secret: hash and time cleared, an open run closed as <c>run_revoked</c>, audit
    /// <c>botAccount.renewerSecretDelete</c>, holder cleared. Reachable whatever the switches (emergency stop, spec 18.8).
    /// <c>false</c> (nothing written or audited) when no secret was set.
    /// </summary>
    Task<bool> DeleteRenewerSecretAsync(AuditActor actor, CancellationToken cancellationToken = default);
}

/// <summary>The body of <c>POST tick</c>, already checked for form by the route.</summary>
/// <param name="SessionState">One of <see cref="Entities.TwitchSessionStates"/>.</param>
/// <param name="SessionExpiresAtUtc">The conservative session expiry of the cookie file; null without a valid file.</param>
public sealed record BotAccountTick(string SessionState, DateTime? SessionExpiresAtUtc);

/// <summary>
/// The body of <c>POST runs/{runId}</c>, already checked for form by the route: the JWT <b>or</b> an error code, and
/// separately the session state and expiry (Revision 5, S5-7). A class, so no generated <c>ToString</c> prints the token.
/// </summary>
public sealed class BotAccountRunReport(string? token, string? errorCode, string sessionState, DateTime? sessionExpiresAtUtc)
{
    public string? Token { get; } = token;

    /// <summary>One of <see cref="BotAccountRenewalCodes.ReportableByRenewer"/>.</summary>
    public string? ErrorCode { get; } = errorCode;

    public string SessionState { get; } = sessionState;

    public DateTime? SessionExpiresAtUtc { get; } = sessionExpiresAtUtc;

    public override string ToString() => $"run report ({(Token is null ? ErrorCode : "token")}, session {SessionState})";
}

/// <summary>What <see cref="IBotAccountRenewalService.TickAsync"/> answered.</summary>
/// <param name="Kind">Unauthorized (401), nothing to do (204) or a run (200).</param>
/// <param name="RunId">The claimed run, only for <see cref="BotAccountTickKind.Run"/>.</param>
/// <param name="BotSevenTvUserId">The bot id the renewer checks the new token against, only for a run.</param>
public sealed record BotAccountTickResult(BotAccountTickKind Kind, Guid? RunId = null, string? BotSevenTvUserId = null)
{
    public static BotAccountTickResult Unauthorized { get; } = new(BotAccountTickKind.Unauthorized);

    public static BotAccountTickResult NothingToDo { get; } = new(BotAccountTickKind.NothingToDo);
}

public enum BotAccountTickKind
{
    /// <summary>The secret did not match under the row lock (rotated or revoked meanwhile): 401, nothing written.</summary>
    Unauthorized,

    /// <summary>The sign of life is booked; no run (204).</summary>
    NothingToDo,

    /// <summary>A run was claimed (200 with run id and bot id).</summary>
    Run,
}

/// <summary>What <see cref="IBotAccountRenewalService.ReportRunAsync"/> did.</summary>
public enum BotAccountRunReportOutcome
{
    /// <summary>The secret did not match under the row lock: 401, nothing written.</summary>
    Unauthorized,

    /// <summary>The result acted, or it repeats the last closed run (204).</summary>
    Acknowledged,

    /// <summary>A foreign run id, or the open run's after its lease: without effect (409).</summary>
    Stale,
}

/// <summary>What <see cref="IBotAccountRenewalService.SetRenewerSecretAsync"/> did.</summary>
public enum BotAccountRenewerSecretSetOutcome
{
    Set,

    /// <summary>Not all three switches are on (404 <c>bot_account_disabled</c>).</summary>
    Disabled,

    /// <summary>Not 32 bytes as unpadded base64url (400 <c>bot_account_renewer_secret_malformed</c>).</summary>
    Malformed,
}
