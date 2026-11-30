using System.Security.Cryptography;
using System.Text;

namespace EmotePurge.Core.Services;

/// <summary>
/// The renewer's machine secret (plan #487 2.13, spec 18.5): 32 random bytes, written as unpadded base64url (43
/// characters), sent as <c>Authorization: Bearer &lt;secret&gt;</c>. The API stores only the SHA-256 of the secret's
/// text (lowercase hex) and compares in constant time; a slow hash buys nothing for 256 random bits. Pure, no I/O. No
/// member ever returns or logs the secret.
/// </summary>
public static class BotAccountRenewerSecret
{
    /// <summary>The secret's length in characters: 32 bytes as unpadded base64url.</summary>
    public const int Length = 43;

    private const string BearerPrefix = "Bearer ";

    /// <summary>
    /// Exactly 43 characters of the base64url alphabet that decode to 32 bytes. No padding, no whitespace, no trimming: a
    /// pasted line break is malformed rather than silently a different secret.
    /// </summary>
    public static bool IsWellFormed(string? secret)
    {
        if (secret is null || secret.Length != Length || !secret.All(IsBase64UrlChar))
        {
            return false;
        }

        // 43 characters carry 258 bits; the last character's low two bits are padding and must be zero, so one secret
        // has exactly one spelling.
        var last = secret[^1];
        return (Base64UrlValue(last) & 0b11) == 0;
    }

    /// <summary>SHA-256 of the secret's UTF-8 text, lowercase hex: what <c>RenewerSecretHash</c> stores.</summary>
    public static string HashHex(string secret)
    {
        ArgumentNullException.ThrowIfNull(secret);
        return Convert.ToHexStringLower(Hash(secret));
    }

    /// <summary>SHA-256 of the secret's UTF-8 text.</summary>
    public static byte[] Hash(string secret)
    {
        ArgumentNullException.ThrowIfNull(secret);
        return SHA256.HashData(Encoding.UTF8.GetBytes(secret));
    }

    /// <summary>
    /// The hash of the bearer value in an <c>Authorization</c> header, or <c>null</c> without a <c>Bearer</c> value. The
    /// value is not checked for form: a wrong one simply never matches. Capped at a few times the secret's length, so a
    /// huge header costs no hashing.
    /// </summary>
    public static byte[]? TryHashBearer(string? authorizationHeader)
    {
        if (authorizationHeader is null
            || !authorizationHeader.StartsWith(BearerPrefix, StringComparison.Ordinal)
            || authorizationHeader.Length - BearerPrefix.Length is 0 or > 4 * Length)
        {
            return null;
        }

        return Hash(authorizationHeader[BearerPrefix.Length..]);
    }

    /// <summary>
    /// Whether <paramref name="presentedHash"/> is the stored hash (lowercase hex), in constant time for equal lengths. A
    /// missing or unreadable stored hash never matches.
    /// </summary>
    public static bool Matches(ReadOnlySpan<byte> presentedHash, string? storedHashHex)
    {
        if (storedHashHex is null || storedHashHex.Length != SHA256.HashSizeInBytes * 2)
        {
            return false;
        }

        Span<byte> stored = stackalloc byte[SHA256.HashSizeInBytes];
        if (Convert.FromHexString(storedHashHex, stored, out _, out var written) != System.Buffers.OperationStatus.Done
            || written != stored.Length)
        {
            return false;
        }

        return CryptographicOperations.FixedTimeEquals(presentedHash, stored);
    }

    private static bool IsBase64UrlChar(char c) =>
        c is (>= 'A' and <= 'Z') or (>= 'a' and <= 'z') or (>= '0' and <= '9') or '-' or '_';

    private static int Base64UrlValue(char c) => c switch
    {
        >= 'A' and <= 'Z' => c - 'A',
        >= 'a' and <= 'z' => c - 'a' + 26,
        >= '0' and <= '9' => c - '0' + 52,
        '-' => 62,
        _ => 63,
    };
}
