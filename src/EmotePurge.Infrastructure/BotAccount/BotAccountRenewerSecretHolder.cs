using EmotePurge.Core.Services;

namespace EmotePurge.Infrastructure.BotAccount;

/// <summary>
/// The API's in-process copy of <c>RenewerSecretHash</c> (plan #487 2.13, spec 18.5, Revision 5 S5-1). The rate-limit
/// partitioner of the machine route reads it synchronously to put a request with the current secret into the renewer's
/// reserved bucket, and the renewer filter uses it as the cheap pre-check. It decides neither alone: the renewal
/// service compares the hash again under the row lock. Filled at start and after every set and revoke by
/// <see cref="IBotAccountRenewalService"/>; the API runs as one instance. Holds a hash only, never the secret.
/// <para>
/// The writers (set, revoke, refresh) hold <see cref="EnterWriterAsync"/> across their transaction and <see cref="Set"/>,
/// so the held hash follows the commit order: two rotations close together cannot leave the older hash in the holder,
/// which would answer the current secret with 401 before the database check.
/// </para>
/// </summary>
public sealed class BotAccountRenewerSecretHolder
{
    private readonly SemaphoreSlim writerGate = new(1, 1);

    private volatile string? hashHex;

    /// <summary>Replaces the held hash; <c>null</c> = no secret, every bearer value is wrong.</summary>
    public void Set(string? storedHashHex) => hashHex = storedHashHex;

    /// <summary>
    /// Enters the one writer section of the process; disposing the result leaves it. A writer holds it from before its
    /// transaction until after <see cref="Set"/>. Readers (<see cref="Matches"/>) never wait for it.
    /// </summary>
    public async Task<IDisposable> EnterWriterAsync(CancellationToken cancellationToken = default)
    {
        await writerGate.WaitAsync(cancellationToken);
        return new WriterSection(writerGate);
    }

    /// <summary>Whether the writer section is held right now (non-blocking; for tests of the gate).</summary>
    internal bool IsWriterHeld => writerGate.CurrentCount == 0;

    /// <summary>Whether a bearer value's hash is the held one, in constant time.</summary>
    public bool Matches(ReadOnlySpan<byte> presentedHash) => BotAccountRenewerSecret.Matches(presentedHash, hashHex);

    public override string ToString() => hashHex is null ? "renewer secret: none" : "renewer secret: set";

    private sealed class WriterSection(SemaphoreSlim gate) : IDisposable
    {
        private int released;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref released, 1) == 0)
            {
                gate.Release();
            }
        }
    }
}
