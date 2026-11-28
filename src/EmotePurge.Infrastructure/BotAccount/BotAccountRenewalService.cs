using EmotePurge.Core.Entities;
using EmotePurge.Core.Messaging;
using EmotePurge.Core.Services;
using EmotePurge.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace EmotePurge.Infrastructure.BotAccount;

/// <summary>
/// <see cref="IBotAccountRenewalService"/> on the one credential row (plan #487 2.13, spec 18.4, 18.5). Registered by
/// the Api's entry point <see cref="BotAccountRegistration.AddBotAccountTokenSealing"/> next to the sealer the swap needs.
/// <para>
/// Every write is one transaction: lock the row <c>FOR UPDATE</c> (<see cref="BotAccountRowLock"/>), compare the
/// presented secret where the machine route writes, decide with <see cref="BotAccountRenewalPolicy"/>, change the row,
/// stage the audit entry, commit; a swap then nudges the worker. <c>PUT</c>/<c>DELETE /token</c> and
/// <c>PUT /kill-switch</c> never touch the run columns: their effect on an open run comes from
/// <c>CredentialVersion</c> and <c>KillSwitchVersion</c> alone, which the swap compares with the claim.
/// </para>
/// <para>
/// The plaintext JWT lives only inside <see cref="ReportRunAsync"/>; it is sealed or dropped there and never logged.
/// Neither the secret nor its hash appears in a log line or an audit entry.
/// </para>
/// </summary>
public sealed class BotAccountRenewalService(
    AppDbContext db,
    IBotAccountTokenSealer sealer,
    BotAccountOptions options,
    WishOptions wishOptions,
    BotAccountRenewerSecretHolder secretHolder,
    IRedisPublisher redisPublisher,
    TimeProvider timeProvider,
    ILogger<BotAccountRenewalService> logger) : IBotAccountRenewalService
{
    private const string TargetType = "botAccount";

    private bool SwitchesOn => BotAccountRenewalPolicy.SwitchesOn(wishOptions.Enabled, options);

    public async Task RefreshSecretHolderAsync(CancellationToken cancellationToken = default)
    {
        using var writer = await secretHolder.EnterWriterAsync(cancellationToken);
        var hash = await db.BotAccountCredentials.AsNoTracking()
            .Where(c => c.Id == BotAccountCredential.SingletonId)
            .Select(c => c.RenewerSecretHash)
            .FirstOrDefaultAsync(cancellationToken);
        secretHolder.Set(hash);
    }

    public async Task<BotAccountTickResult> TickAsync(
        byte[] presentedSecretHash, BotAccountTick tick, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(presentedSecretHash);
        ArgumentNullException.ThrowIfNull(tick);

        BotAccountTickResult result;
        await using (var transaction = await db.Database.BeginTransactionAsync(cancellationToken))
        {
            var row = await db.LockBotAccountForUpdateAsync(createIfMissing: false, cancellationToken);
            if (row is null || !BotAccountRenewerSecret.Matches(presentedSecretHash, row.RenewerSecretHash))
            {
                await transaction.RollbackAsync(cancellationToken);
                LogSecretMismatchUnderLock("tick");
                return BotAccountTickResult.Unauthorized;
            }

            // Read after the lock: a tick that waited for it decides with the time it got the row.
            var now = UtcNow();
            var wasFailing = BotAccountRenewalPolicy.IsRenewalFailing(row);

            row.RenewerSeenAtUtc = now;
            row.TwitchSessionState = tick.SessionState;
            row.TwitchSessionExpiresAtUtc = ToDatabasePrecision(tick.SessionExpiresAtUtc);

            if (BotAccountRenewalPolicy.IsLeaseExpired(row, now))
            {
                logger.LogWarning(
                    "Bot account renewal: run {RunId} reported no result within its lease; booked as {Outcome}.",
                    row.RenewalRunId, BotAccountRenewalCodes.RunInterrupted);
                CloseRun(row, BotAccountRenewalCodes.RunInterrupted, BotAccountRenewalCodes.RunInterrupted);
            }

            result = BotAccountTickResult.NothingToDo;
            if (SwitchesOn && BotAccountRenewalPolicy.IsDue(row, tick.SessionState, options.Renewal.LeadDays, now))
            {
                var runId = Guid.NewGuid();
                row.RenewalRunId = runId;
                row.RenewalRunStartedAtUtc = now;
                row.RenewalRunRequestedAtUtc = row.RenewalRequestedAtUtc;
                row.RenewalRunCredentialVersion = row.CredentialVersion;
                row.RenewalRunKillSwitchVersion = row.KillSwitchVersion;

                // Pre-booked: a crash in the middle of the run counts as a failed attempt; only a success resets both.
                row.RenewalFailureCount++;
                row.NextRenewalAttemptAtUtc = now + BotAccountRenewalPolicy.BackoffAfter(row.RenewalFailureCount);
                result = new BotAccountTickResult(BotAccountTickKind.Run, runId, row.BotSevenTvUserId);
            }

            AuditIfFailingNow(wasFailing, row, now);
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        if (result.Kind == BotAccountTickKind.Run)
        {
            logger.LogInformation("Bot account renewal: run {RunId} claimed.", result.RunId);
        }

        return result;
    }

    public async Task<BotAccountRunReportOutcome> ReportRunAsync(
        byte[] presentedSecretHash, Guid runId, BotAccountRunReport report, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(presentedSecretHash);
        ArgumentNullException.ThrowIfNull(report);

        // Read and sealed before the transaction (RSA is the slow part and does not depend on the row); a token that ends
        // up rejected is simply dropped with its seal.
        var claims = report.Token is null ? null : BotAccountJwt.TryReadClaims(report.Token);
        var sealedToken = claims is null ? null : TrySeal(report.Token!);

        string outcome;
        bool swapped;
        await using (var transaction = await db.Database.BeginTransactionAsync(cancellationToken))
        {
            var row = await db.LockBotAccountForUpdateAsync(createIfMissing: false, cancellationToken);
            if (row is null || !BotAccountRenewerSecret.Matches(presentedSecretHash, row.RenewerSecretHash))
            {
                await transaction.RollbackAsync(cancellationToken);
                LogSecretMismatchUnderLock("result");
                return BotAccountRunReportOutcome.Unauthorized;
            }

            var now = UtcNow();
            switch (BotAccountRenewalPolicy.DecideResult(row, runId, now))
            {
                case BotAccountRunResultDecision.Repeat:
                    // A repeat after a lost answer: the receipt is booked already, nothing changes.
                    await transaction.RollbackAsync(cancellationToken);
                    return BotAccountRunReportOutcome.Acknowledged;

                case BotAccountRunResultDecision.Stale:
                    // Without effect: no swap, no booking, no counter, no audit; the next tick closes an expired lease.
                    await transaction.RollbackAsync(cancellationToken);
                    logger.LogInformation("Bot account renewal: a result for run {RunId} came stale and was dropped.", runId);
                    return BotAccountRunReportOutcome.Stale;
            }

            var wasFailing = BotAccountRenewalPolicy.IsRenewalFailing(row);

            // Booked whatever the outcome, in this commit: a lost session reported with a good JWT stays visible even if
            // the renewer falls silent afterwards (Revision 5, S5-7).
            row.TwitchSessionState = report.SessionState;
            row.TwitchSessionExpiresAtUtc = ToDatabasePrecision(report.SessionExpiresAtUtc);

            // The route lets exactly one of token and code through; a report with neither could only book a failure.
            var failure = report.Token is null
                ? report.ErrorCode ?? BotAccountRenewalCodes.SwapRejected
                : BotAccountRenewalPolicy.RejectSwap(row, claims, sealer.KeyFingerprint, now)
                    ?? (sealedToken is null ? BotAccountRenewalCodes.SwapRejected : null);

            swapped = failure is null;
            if (swapped)
            {
                Swap(row, sealedToken!, claims!.ExpiresAtUtc, now);
                outcome = BotAccountRenewalCodes.Succeeded;
            }
            else
            {
                outcome = failure ?? BotAccountRenewalCodes.SwapRejected;

                // "Renew now" is acknowledged by a definite error, not by a transient one (spec 18.4).
                if (BotAccountRenewalCodes.IsDefinite(outcome))
                {
                    AcknowledgeRequest(row);
                }

                CloseRun(row, outcome, outcome);
            }

            AuditIfFailingNow(wasFailing, row, now);
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        if (swapped)
        {
            logger.LogInformation("Bot account renewal: run {RunId} swapped in a new token.", runId);
            await NudgeWorkerAsync(cancellationToken);
        }
        else
        {
            logger.LogWarning("Bot account renewal: run {RunId} ended with {Outcome}; the stored token is unchanged.", runId, outcome);
        }

        return BotAccountRunReportOutcome.Acknowledged;
    }

    public async Task<bool> RequestRenewalAsync(AuditActor actor, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(actor);
        if (!SwitchesOn)
        {
            return false;
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var row = await db.LockBotAccountForUpdateAsync(createIfMissing: true, cancellationToken)
            ?? throw new InvalidOperationException("The bot account row is missing right after its upsert.");
        var now = UtcNow();
        row.RenewalRequestedAtUtc = now;
        row.NextRenewalAttemptAtUtc = now;
        db.AddAuditEntry(actor, AuditActions.BotAccountRenewRequested, targetType: TargetType, occurredAtUtc: now);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return true;
    }

    public async Task<BotAccountRenewerSecretSetOutcome> SetRenewerSecretAsync(
        string? secret, AuditActor actor, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(actor);
        if (!SwitchesOn)
        {
            return BotAccountRenewerSecretSetOutcome.Disabled;
        }

        if (!BotAccountRenewerSecret.IsWellFormed(secret))
        {
            return BotAccountRenewerSecretSetOutcome.Malformed;
        }

        var hash = BotAccountRenewerSecret.HashHex(secret!);

        // The writer section spans commit and Set, so the holder follows the commit order (see the holder).
        using var writer = await secretHolder.EnterWriterAsync(cancellationToken);
        await using (var transaction = await db.Database.BeginTransactionAsync(cancellationToken))
        {
            var row = await db.LockBotAccountForUpdateAsync(createIfMissing: true, cancellationToken)
                ?? throw new InvalidOperationException("The bot account row is missing right after its upsert.");
            var now = UtcNow();
            RevokeOpenRun(row);
            row.RenewerSecretHash = hash;
            row.RenewerSecretSetAtUtc = now;
            db.AddAuditEntry(actor, AuditActions.BotAccountRenewerSecretSet, targetType: TargetType, occurredAtUtc: now);
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        // After the commit: a request that passes the filter with the old hash in between fails the check under the lock.
        secretHolder.Set(hash);
        logger.LogInformation("Bot account renewal: the renewer secret was set.");
        return BotAccountRenewerSecretSetOutcome.Set;
    }

    public async Task<bool> DeleteRenewerSecretAsync(AuditActor actor, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(actor);

        using var writer = await secretHolder.EnterWriterAsync(cancellationToken);
        await using (var transaction = await db.Database.BeginTransactionAsync(cancellationToken))
        {
            var row = await db.LockBotAccountForUpdateAsync(createIfMissing: false, cancellationToken);
            if (row?.RenewerSecretHash is null)
            {
                await transaction.RollbackAsync(cancellationToken);
                secretHolder.Set(null);
                return false;
            }

            var now = UtcNow();
            RevokeOpenRun(row);
            row.RenewerSecretHash = null;
            row.RenewerSecretSetAtUtc = null;
            db.AddAuditEntry(actor, AuditActions.BotAccountRenewerSecretDelete, targetType: TargetType, occurredAtUtc: now);
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        secretHolder.Set(null);
        logger.LogInformation("Bot account renewal: the renewer secret was revoked.");
        return true;
    }

    // The swap's writes (spec 18.4). IdentityVersion, the bot id, the fingerprint and the 429 pause stay: the renewal
    // changes the token, not the account. The worker sees the new CredentialVersion and verifies the token once.
    private void Swap(BotAccountCredential row, string sealedToken, DateTime expiresAt, DateTime now)
    {
        var previousExpiresAt = row.ExpiresAtUtc;
        var newExpiresAt = ToDatabasePrecision(expiresAt)!.Value;

        row.SealedToken = sealedToken;
        row.ExpiresAtUtc = newExpiresAt;
        row.SetAtUtc = now;
        row.Status = BotAccountStatus.Valid;
        row.LastErrorCode = null;
        row.LastVerifiedAtUtc = null;
        row.CredentialVersion++;

        AcknowledgeRequest(row);
        row.RenewalFailureCount = 0;
        row.NextRenewalAttemptAtUtc = null;
        row.LastRenewalSucceededAtUtc = now;
        row.LastRenewalErrorCode = null;
        CloseRun(row, BotAccountRenewalCodes.Succeeded, errorCode: null);

        db.AddAuditEntry(
            AuditActor.System,
            AuditActions.BotAccountRenewed,
            targetType: TargetType,
            details: new { previousExpiresAtUtc = previousExpiresAt, expiresAtUtc = newExpiresAt },
            occurredAtUtc: now);
    }

    // "Renew now" is cleared only when it is the click this run took over: a later click stays pending (spec 18.4).
    private static void AcknowledgeRequest(BotAccountCredential row)
    {
        if (row.RenewalRequestedAtUtc == row.RenewalRunRequestedAtUtc)
        {
            row.RenewalRequestedAtUtc = null;
        }
    }

    // Every effective close writes the receipt and empties the run columns in the same commit (Revision 5, S5-2).
    private static void CloseRun(BotAccountCredential row, string outcome, string? errorCode)
    {
        row.LastRenewalRunId = row.RenewalRunId;
        row.LastRenewalRunOutcome = outcome;
        if (errorCode is not null)
        {
            row.LastRenewalErrorCode = errorCode;
        }

        row.RenewalRunId = null;
        row.RenewalRunStartedAtUtc = null;
        row.RenewalRunRequestedAtUtc = null;
        row.RenewalRunCredentialVersion = null;
        row.RenewalRunKillSwitchVersion = null;
    }

    // Setting and revoking the secret close an open run, so no result of the old generation acts any more (S5-4). The
    // run counts for no alarm: its pre-booked attempt is taken back, the error code of earlier runs stays.
    private static void RevokeOpenRun(BotAccountCredential row)
    {
        if (!BotAccountRenewalPolicy.HasOpenRun(row))
        {
            return;
        }

        row.RenewalFailureCount = Math.Max(0, row.RenewalFailureCount - 1);
        CloseRun(row, BotAccountRenewalCodes.RunRevoked, errorCode: null);
    }

    // botAccount.renewalFailed only on the change into the alarm state (spec 18.4, 18.7).
    private void AuditIfFailingNow(bool wasFailing, BotAccountCredential row, DateTime now)
    {
        if (wasFailing || !BotAccountRenewalPolicy.IsRenewalFailing(row))
        {
            return;
        }

        db.AddAuditEntry(
            AuditActor.System,
            AuditActions.BotAccountRenewalFailed,
            targetType: TargetType,
            details: new { errorCode = row.LastRenewalErrorCode },
            occurredAtUtc: now);
    }

    // Null when the sealer refuses (switch off, oversized token): the swap is then rejected. No message is logged, the
    // sealer's own never contains the token.
    private string? TrySeal(string token)
    {
        try
        {
            return sealer.Seal(token);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return null;
        }
    }

    private void LogSecretMismatchUnderLock(string route) =>
        logger.LogWarning(
            "Bot account renewal: a {Route} request's secret no longer matched under the row lock (rotated or revoked meanwhile); nothing written.",
            route);

    // Committed before announced, as in BotAccountService: a Redis outage must not turn a stored swap into an error.
    private async Task NudgeWorkerAsync(CancellationToken cancellationToken)
    {
        try
        {
            await redisPublisher.PublishAsync(BotCommands.Channel, BotCommands.BotAccountPrefix, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(
                "Bot account renewal: publishing the worker nudge failed ({ExceptionType}); the row is committed and the worker's poll converges.",
                ex.GetType().Name);
        }
    }

    private DateTime UtcNow() => ToDatabasePrecision(timeProvider.GetUtcNow().UtcDateTime)!.Value;

    // Postgres keeps microseconds; trimmed so what is written reads back equal.
    private static DateTime? ToDatabasePrecision(DateTime? value)
    {
        if (value is not { } instant)
        {
            return null;
        }

        var utc = instant.Kind == DateTimeKind.Unspecified ? DateTime.SpecifyKind(instant, DateTimeKind.Utc) : instant.ToUniversalTime();
        return new DateTime(utc.Ticks - (utc.Ticks % 10), DateTimeKind.Utc);
    }
}
