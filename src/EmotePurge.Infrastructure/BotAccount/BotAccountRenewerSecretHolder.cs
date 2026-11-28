using EmotePurge.Core.Services;

namespace EmotePurge.Infrastructure.BotAccount;

/// <summary>
/// The API's in-process copy of <c>RenewerSecretHash</c> (plan #487 2.13, spec 18.5, Revision 5 S5-1). The rate-limit
/// partitioner of the machine route reads it synchronously to put a request with the current secret into the renewer's
/// reserved bucket, and the renewer filter uses it as the cheap pre-check. It decides neither alone: the renewal
/// service compares the hash again under the row lock. Filled at start and after every set and revoke by
/// <see cref="IBotAccountRenewalService"/>; the API runs as one instance. Holds a hash only, never the secret.
/// </summary>
public sealed class BotAccountRenewerSecretHolder
{
    private volatile string? hashHex;

    /// <summary>Replaces the held hash; <c>null</c> = no secret, every bearer value is wrong.</summary>
    public void Set(string? storedHashHex) => hashHex = storedHashHex;

    /// <summary>Whether a bearer value's hash is the held one, in constant time.</summary>
    public bool Matches(ReadOnlySpan<byte> presentedHash) => BotAccountRenewerSecret.Matches(presentedHash, hashHex);

    public override string ToString() => hashHex is null ? "renewer secret: none" : "renewer secret: set";
}
