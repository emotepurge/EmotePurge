using System.Text.Json;

namespace EmotePurge.Core.Services;

/// <summary>
/// The form check of the bot account's 7TV token (spec 7.3): three base64url segments, a JSON payload with a numeric
/// <c>exp</c>. The signature is <b>not</b> verified; <c>exp</c> is read for display and for rejecting a token that has
/// already expired. Pure, no I/O. Every deviation reads as "malformed" (<c>bot_account_token_malformed</c>); a token
/// without <c>exp</c> is malformed too, because the admin page has to show the expiry (spec 7.7).
/// </summary>
public static class BotAccountJwt
{
    /// <summary>Upper bound for a token, in characters. Anything longer is malformed (plan #487 T2).</summary>
    public const int MaxLength = 8 * 1024;

    // DateTimeOffset.MaxValue as Unix seconds; beyond it FromUnixTimeSeconds throws.
    private const long MaxUnixSeconds = 253_402_300_799;

    /// <summary>
    /// Returns <c>exp</c> as a UTC <see cref="DateTime"/>, or <c>null</c> when the token is not of JWT form or carries
    /// no positive numeric <c>exp</c>.
    /// </summary>
    public static DateTime? TryReadExpiry(string? token)
    {
        if (TryReadPayload(token) is not { } payload || !ReadClaims(payload, out var exp, out _, out _))
        {
            return null;
        }

        return exp;
    }

    /// <summary>
    /// The claims a renewal swap checks (plan #487 2.13, spec 18.4): <c>exp</c> as for <see cref="TryReadExpiry"/>, plus
    /// <c>iat</c> (a positive NumericDate like <c>exp</c>, required) and <c>sub</c> (a non-empty string, required).
    /// <c>null</c> for every token <see cref="TryReadExpiry"/> rejects and for one without a usable <c>iat</c> or
    /// <c>sub</c>. The values are read for comparison only; the signature is still not verified.
    /// </summary>
    public static BotAccountJwtClaims? TryReadClaims(string? token)
    {
        if (TryReadPayload(token) is not { } payload || !ReadClaims(payload, out var exp, out var iat, out var sub)
            || iat is not { } issuedAt || string.IsNullOrEmpty(sub))
        {
            return null;
        }

        return new BotAccountJwtClaims(exp, issuedAt, sub);
    }

    // The payload of a token of JWT form: three base64url segments, a JSON object as header. Null otherwise.
    private static byte[]? TryReadPayload(string? token)
    {
        if (string.IsNullOrEmpty(token) || token.Length > MaxLength)
        {
            return null;
        }

        var segments = token.Split('.');
        if (segments.Length != 3 || !segments.All(IsBase64UrlSegment))
        {
            return null;
        }

        var header = DecodeBase64Url(segments[0]);
        var payload = DecodeBase64Url(segments[1]);
        var signature = DecodeBase64Url(segments[2]);
        if (header is null || payload is null || signature is null || !IsJsonObject(header))
        {
            return null;
        }

        return payload;
    }

    // False unless the payload is a JSON object with a usable exp. iat and sub are optional here and null when absent or
    // unusable; TryReadClaims requires them.
    private static bool ReadClaims(byte[] payload, out DateTime exp, out DateTime? iat, out string? sub)
    {
        exp = default;
        iat = null;
        sub = null;
        try
        {
            using var document = JsonDocument.Parse(payload);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("exp", out var expElement)
                || ReadNumericDate(expElement) is not { } expiresAt)
            {
                return false;
            }

            exp = expiresAt;
            if (root.TryGetProperty("iat", out var iatElement))
            {
                iat = ReadNumericDate(iatElement);
            }

            if (root.TryGetProperty("sub", out var subElement) && subElement.ValueKind == JsonValueKind.String)
            {
                sub = TryReadString(subElement);
            }

            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    // GetString throws InvalidOperationException for a string that is no valid UTF-16 once unescaped (an unpaired surrogate
    // such as "\uD800"); such a claim is unusable, not an error, so expiry-only reads stay independent of it.
    private static string? TryReadString(JsonElement value)
    {
        try
        {
            return value.GetString();
        }
        catch (InvalidOperationException)
        {
            return null;
        }
    }

    private static DateTime? ReadNumericDate(JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Number)
        {
            return null;
        }

        long seconds;
        if (value.TryGetInt64(out var whole))
        {
            seconds = whole;
        }
        else if (value.TryGetDouble(out var fractional) && double.IsFinite(fractional) && fractional > 0 && fractional < MaxUnixSeconds)
        {
            // RFC 7519 allows a fractional NumericDate; the whole second is enough here.
            seconds = (long)Math.Floor(fractional);
        }
        else
        {
            return null;
        }

        if (seconds <= 0 || seconds > MaxUnixSeconds)
        {
            return null;
        }

        return DateTimeOffset.FromUnixTimeSeconds(seconds).UtcDateTime;
    }

    private static bool IsJsonObject(byte[] json)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            return document.RootElement.ValueKind == JsonValueKind.Object;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static bool IsBase64UrlSegment(string segment) =>
        segment.Length > 0 && segment.All(c => c is (>= 'A' and <= 'Z') or (>= 'a' and <= 'z') or (>= '0' and <= '9') or '-' or '_');

    private static byte[]? DecodeBase64Url(string segment)
    {
        // A remainder of 1 is impossible for base64 of whole bytes.
        if (segment.Length % 4 == 1)
        {
            return null;
        }

        var padded = segment.Replace('-', '+').Replace('_', '/');
        padded += new string('=', (4 - padded.Length % 4) % 4);
        try
        {
            return Convert.FromBase64String(padded);
        }
        catch (FormatException)
        {
            return null;
        }
    }
}

/// <summary>The claims <see cref="BotAccountJwt.TryReadClaims"/> reads; no <c>ToString</c> beyond the record's, and no token.</summary>
/// <param name="ExpiresAtUtc"><c>exp</c>.</param>
/// <param name="IssuedAtUtc"><c>iat</c>.</param>
/// <param name="Subject"><c>sub</c>: for a 7TV token the account's 7TV id.</param>
public sealed record BotAccountJwtClaims(DateTime ExpiresAtUtc, DateTime IssuedAtUtc, string Subject);
