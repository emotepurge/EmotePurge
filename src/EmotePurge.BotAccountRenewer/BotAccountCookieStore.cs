using System.Security.Cryptography;
using EmotePurge.Core.Services;
using Microsoft.Extensions.Options;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// The bot account's Twitch session on the renewer host (plan #487 2.13, spec 18.2, 18.4): the active file
/// (<see cref="ActiveFileName"/>), whose only writer is the renewer, and the incoming file (<see cref="IncomingFileName"/>)
/// the operator drops next to it. The form check is <see cref="TwitchSessionCookieSet"/> in Core. Nothing here logs; the
/// callers log codes, never a cookie value.
/// </summary>
public interface IBotAccountCookieStore
{
    /// <summary>
    /// Takes over the incoming file. Called at the start of a tick only, never during a run (spec 18.2): a valid file
    /// unchanged for at least <see cref="FileBotAccountCookieStore.IncomingQuietPeriod"/> replaces the active one
    /// atomically (normalised to the required cookies) and is deleted; an invalid one older than
    /// <see cref="FileBotAccountCookieStore.IncomingRejectAfter"/> is renamed to <see cref="FileBotAccountCookieStore.RejectedFileName"/>,
    /// the active file untouched.
    /// </summary>
    Task<BotAccountIncomingResult> AdoptIncomingAsync(CancellationToken cancellationToken = default);

    /// <summary>Reads and checks the active file, with the hash of its content for the write-back's comparison.</summary>
    Task<BotAccountCookieSnapshot> ReadAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// Writes <paramref name="file"/> back after a run with a valid JWT, atomically and with mode 600, but only while the
    /// active file is unchanged since <paramref name="runStart"/> and no incoming file lies next to it (the fresh file
    /// wins, spec 18.2).
    /// </summary>
    Task<BotAccountWriteBackResult> WriteBackAsync(
        BotAccountCookieSnapshot runStart, TwitchSessionFile file, CancellationToken cancellationToken = default);
}

/// <summary>The active file at one moment: its state, its checked content and the hash of its bytes.</summary>
/// <param name="State">Valid, malformed (also: no file) or lost.</param>
/// <param name="File">The checked content; null when malformed.</param>
/// <param name="Problem">Why it is malformed; <see cref="TwitchSessionFileProblem.Missing"/> without a file,
/// <see cref="TwitchSessionFileProblem.Unreadable"/> when it cannot be read.</param>
/// <param name="ContentHash">SHA-256 of the bytes read; null without a readable file.</param>
public sealed record BotAccountCookieSnapshot(
    TwitchSessionFileState State, TwitchSessionFile? File, TwitchSessionFileProblem? Problem, byte[]? ContentHash)
{
    /// <summary>The value <c>tick</c> and the result report (<c>TwitchSessionStates</c>).</summary>
    public string SessionState => State switch
    {
        TwitchSessionFileState.Valid => Core.Entities.TwitchSessionStates.Valid,
        TwitchSessionFileState.Lost => Core.Entities.TwitchSessionStates.Lost,
        _ => Core.Entities.TwitchSessionStates.Malformed,
    };

    /// <summary>The conservative expiry reported to the API; null unless valid.</summary>
    public DateTime? SessionExpiresAtUtc => State == TwitchSessionFileState.Valid ? File?.SessionExpiresAtUtc : null;
}

public enum BotAccountIncomingOutcome
{
    /// <summary>No incoming file.</summary>
    None,

    /// <summary>The incoming file replaced the active one and was deleted.</summary>
    Adopted,

    /// <summary>A valid incoming file changed less than a minute ago; looked at again next tick.</summary>
    Waiting,

    /// <summary>An invalid incoming file younger than ten minutes (perhaps still being copied); left in place.</summary>
    InvalidWaiting,

    /// <summary>An invalid incoming file older than ten minutes, renamed to <c>incoming.rejected</c>.</summary>
    Rejected,

    /// <summary>An invalid incoming file older than ten minutes that could not be renamed either; left in place.</summary>
    RejectFailed,
}

/// <summary>What <see cref="IBotAccountCookieStore.AdoptIncomingAsync"/> did, with the form problem of an invalid file.</summary>
public sealed record BotAccountIncomingResult(BotAccountIncomingOutcome Outcome, TwitchSessionFileProblem? Problem = null);

public enum BotAccountWriteBackResult
{
    Written,

    /// <summary>The active file changed since the run started (replaced from outside); nothing written.</summary>
    FileChanged,

    /// <summary>An incoming file lies next to the active one; nothing written, the next tick adopts it.</summary>
    IncomingPresent,
}

/// <summary>The file implementation of <see cref="IBotAccountCookieStore"/> in <see cref="BotAccountRenewerOptions.DataDirectory"/>.</summary>
public sealed class FileBotAccountCookieStore(IOptions<BotAccountRenewerOptions> options, TimeProvider timeProvider) : IBotAccountCookieStore
{
    public const string ActiveFileName = "session.json";
    public const string IncomingFileName = "incoming.json";
    public const string RejectedFileName = "incoming.rejected";

    /// <summary>An incoming file is taken over only after this long without a change (spec 18.2).</summary>
    public static readonly TimeSpan IncomingQuietPeriod = TimeSpan.FromMinutes(1);

    /// <summary>An invalid incoming file is set aside after this long (spec 18.2).</summary>
    public static readonly TimeSpan IncomingRejectAfter = TimeSpan.FromMinutes(10);

    private readonly string _directory = options.Value.DataDirectory;

    private string ActivePath => Path.Combine(_directory, ActiveFileName);

    private string IncomingPath => Path.Combine(_directory, IncomingFileName);

    private string RejectedPath => Path.Combine(_directory, RejectedFileName);

    public async Task<BotAccountIncomingResult> AdoptIncomingAsync(CancellationToken cancellationToken = default)
    {
        byte[]? bytes;
        var unreadable = false;
        try
        {
            bytes = await TryReadBytesAsync(IncomingPath, cancellationToken);
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException)
        {
            // An unreadable incoming file is an invalid one: it must never stop the tick (the active file is untouched).
            bytes = null;
            unreadable = true;
        }

        if (bytes is null && !unreadable)
        {
            return new BotAccountIncomingResult(BotAccountIncomingOutcome.None);
        }

        var now = timeProvider.GetUtcNow().UtcDateTime;
        var age = now - File.GetLastWriteTimeUtc(IncomingPath);
        var check = unreadable
            ? TwitchSessionFileReadResult.Malformed(TwitchSessionFileProblem.Unreadable)
            : TwitchSessionCookieSet.Parse(bytes!, now);
        if (check.State != TwitchSessionFileState.Valid)
        {
            if (age < IncomingRejectAfter)
            {
                return new BotAccountIncomingResult(BotAccountIncomingOutcome.InvalidWaiting, check.Problem);
            }

            try
            {
                File.Move(IncomingPath, RejectedPath, overwrite: true);
            }
            catch (Exception e) when (e is UnauthorizedAccessException or IOException)
            {
                return new BotAccountIncomingResult(BotAccountIncomingOutcome.RejectFailed, check.Problem);
            }

            return new BotAccountIncomingResult(BotAccountIncomingOutcome.Rejected, check.Problem);
        }

        if (age < IncomingQuietPeriod)
        {
            return new BotAccountIncomingResult(BotAccountIncomingOutcome.Waiting);
        }

        SessionFileWriter.WriteAtomic(ActivePath, TwitchSessionCookieSet.Serialize(check.File!));
        File.Delete(IncomingPath);
        return new BotAccountIncomingResult(BotAccountIncomingOutcome.Adopted);
    }

    public async Task<BotAccountCookieSnapshot> ReadAsync(CancellationToken cancellationToken = default)
    {
        byte[]? bytes;
        try
        {
            bytes = await TryReadBytesAsync(ActivePath, cancellationToken);
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException)
        {
            // An unreadable active file (wrong owner or mode after a restore) is a malformed one: the tick still goes out
            // and reports it, so the session state alarms instead of the renewer falling silent.
            return new BotAccountCookieSnapshot(TwitchSessionFileState.Malformed, null, TwitchSessionFileProblem.Unreadable, null);
        }

        if (bytes is null)
        {
            return new BotAccountCookieSnapshot(TwitchSessionFileState.Malformed, null, TwitchSessionFileProblem.Missing, null);
        }

        var check = TwitchSessionCookieSet.Parse(bytes, timeProvider.GetUtcNow().UtcDateTime);
        return new BotAccountCookieSnapshot(check.State, check.File, check.Problem, SHA256.HashData(bytes));
    }

    public async Task<BotAccountWriteBackResult> WriteBackAsync(
        BotAccountCookieSnapshot runStart, TwitchSessionFile file, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(runStart);
        ArgumentNullException.ThrowIfNull(file);
        if (File.Exists(IncomingPath))
        {
            return BotAccountWriteBackResult.IncomingPresent;
        }

        var current = await TryReadBytesAsync(ActivePath, cancellationToken);
        if (current is null || runStart.ContentHash is null || !CryptographicOperations.FixedTimeEquals(SHA256.HashData(current), runStart.ContentHash))
        {
            return BotAccountWriteBackResult.FileChanged;
        }

        SessionFileWriter.WriteAtomic(ActivePath, TwitchSessionCookieSet.Serialize(file));
        return BotAccountWriteBackResult.Written;
    }

    // Reads at most one byte beyond the size cap, so an oversized file is recognised without reading it whole.
    private static async Task<byte[]?> TryReadBytesAsync(string path, CancellationToken cancellationToken)
    {
        try
        {
            await using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            var buffer = new byte[TwitchSessionCookieSet.MaxFileBytes + 1];
            var total = 0;
            int read;
            while (total < buffer.Length && (read = await stream.ReadAsync(buffer.AsMemory(total), cancellationToken)) > 0)
            {
                total += read;
            }

            return buffer[..total];
        }
        catch (FileNotFoundException)
        {
            return null;
        }
        catch (DirectoryNotFoundException)
        {
            return null;
        }
    }
}
