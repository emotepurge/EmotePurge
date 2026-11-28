using System.Globalization;
using System.Text.Json;

namespace EmotePurge.Core.Services;

/// <summary>
/// The form check and the rules of the bot account's Twitch session file (plan #487 2.13, spec 18.2, 18.4). The one
/// implementation shared by the renewer (start, every tick, incoming file, write-back) and its helper mode
/// <c>capture-session</c>: whatever the helper writes has passed <see cref="Parse"/>, the same check the renewer runs.
/// Pure, no I/O.
/// <para>
/// Required names come from gate G0b (protocol <c>docs/nachtlaeufe/live-487-renewal-probe-2026-11-28.md</c>, "Kleinste
/// Cookie-Menge"): <c>persistent</c> alone carries the 7TV login, <c>auth-token</c> alone does not. The file keeps only
/// the required cookies with all attributes as Twitch set them, never rebuilt into another domain cookie.
/// </para>
/// <para>
/// File form: a JSON object <c>{"format":1,"sessionExpiresAtUtc":…,"cookies":[…]}</c> whose list has the shape of
/// Playwright's <c>cookies()</c> (<c>name</c>, <c>value</c>, <c>domain</c>, <c>path</c>, <c>expires</c>,
/// <c>httpOnly</c>, <c>secure</c>, <c>sameSite</c>); <c>sessionExpiresAtUtc</c> is the conservative expiry (spec 18.2).
/// A plain list in that shape (as exported during G0b) is read too, its conservative expiry being that of the required
/// cookies. After a run in which Twitch deleted a required cookie the renewer writes <c>{"format":1,"lostAtUtc":…,
/// "cookies":[]}</c>, which reads as <see cref="TwitchSessionFileState.Lost"/> until a new file arrives.
/// </para>
/// </summary>
public static class TwitchSessionCookieSet
{
    /// <summary>Upper bound of the file, in bytes (spec 18.2).</summary>
    public const int MaxFileBytes = 16 * 1024;

    /// <summary>The domain every required cookie carries, exactly as Twitch sets it.</summary>
    public const string RequiredDomain = ".twitch.tv";

    /// <summary>The one format version this code writes and reads.</summary>
    public const int FormatVersion = 1;

    private const string TwitchDomain = "twitch.tv";

    /// <summary>The cookie names a session file must hold exactly once each (G0b, 2026-11-28).</summary>
    public static readonly IReadOnlyList<string> RequiredNames = ["persistent"];

    private static readonly HashSet<string> SameSiteValues = new(StringComparer.Ordinal) { "Strict", "Lax", "None" };

    private static readonly JsonWriterOptions WriterOptions = new() { Indented = true };

    /// <summary>
    /// Reads and checks a session file: at most <see cref="MaxFileBytes"/>, every cookie under <c>twitch.tv</c>, every
    /// required name exactly once, with <see cref="RequiredDomain"/>, a non-empty value and an expiry after
    /// <paramref name="nowUtc"/>, every attribute of Playwright's shape present. A valid file comes back normalised to
    /// its required cookies with the conservative expiry; anything else is malformed with a reason code that names no
    /// value.
    /// </summary>
    public static TwitchSessionFileReadResult Parse(ReadOnlySpan<byte> utf8Json, DateTime nowUtc)
    {
        if (utf8Json.Length > MaxFileBytes)
        {
            return TwitchSessionFileReadResult.Malformed(TwitchSessionFileProblem.TooLarge);
        }

        try
        {
            using var document = JsonDocument.Parse(utf8Json.ToArray());
            return Read(document.RootElement, nowUtc);
        }
        catch (JsonException)
        {
            return TwitchSessionFileReadResult.Malformed(TwitchSessionFileProblem.NotJson);
        }
    }

    /// <summary>
    /// The helper's export (spec 18.2, AK121): picks the required names out of everything the browser holds (any domain),
    /// builds the file and runs it through <see cref="Parse"/>, so the helper writes nothing the renewer would reject. A
    /// required name under a foreign domain, twice, empty, expired or too large fails here.
    /// </summary>
    public static TwitchSessionExport Export(IEnumerable<TwitchSessionCookie> browserCookies, DateTime nowUtc)
    {
        ArgumentNullException.ThrowIfNull(browserCookies);
        var required = browserCookies.Where(c => RequiredNames.Contains(c.Name, StringComparer.Ordinal)).ToList();
        var draft = Serialize(new TwitchSessionFile(required, ConservativeExpiry(required), null));
        var check = Parse(draft, nowUtc);
        return check.State == TwitchSessionFileState.Valid
            ? new TwitchSessionExport(Serialize(check.File!), check.File!.SessionExpiresAtUtc, null)
            : new TwitchSessionExport(null, null, check.Problem);
    }

    /// <summary>
    /// The write-back rules after a run with a valid JWT (spec 18.2, 18.4): the required cookies as the browser holds them
    /// afterwards, with their attributes; a shortened expiry counts at once, a lengthened one only once a run succeeded
    /// after the previously reported expiry (then sliding is proven), and a deleted or expired required cookie makes the
    /// session <see cref="TwitchSessionFileState.Lost"/>.
    /// </summary>
    public static TwitchSessionMerge MergeAfterRun(TwitchSessionFile before, IEnumerable<TwitchSessionCookie> cookiesAfterRun, DateTime nowUtc)
    {
        ArgumentNullException.ThrowIfNull(before);
        ArgumentNullException.ThrowIfNull(cookiesAfterRun);
        var after = cookiesAfterRun.ToList();
        var kept = new List<TwitchSessionCookie>();
        foreach (var name in RequiredNames)
        {
            var match = after.Where(c => c.Name == name && c.Domain == RequiredDomain).ToList();
            if (match.Count != 1 || string.IsNullOrEmpty(match[0].Value) || ExpiryOf(match[0]) is not { } expires || expires <= nowUtc)
            {
                return new TwitchSessionMerge(TwitchSessionFileState.Lost, new TwitchSessionFile([], null, nowUtc));
            }

            kept.Add(match[0]);
        }

        var observed = ConservativeExpiry(kept)!.Value;
        var reported = before.SessionExpiresAtUtc is not { } previous || nowUtc >= previous || observed < previous
            ? observed
            : previous;
        return new TwitchSessionMerge(TwitchSessionFileState.Valid, new TwitchSessionFile(kept, reported, null));
    }

    /// <summary>The file form of <paramref name="file"/>, UTF-8 JSON. Never logged.</summary>
    public static byte[] Serialize(TwitchSessionFile file)
    {
        ArgumentNullException.ThrowIfNull(file);
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream, WriterOptions))
        {
            writer.WriteStartObject();
            writer.WriteNumber("format", FormatVersion);
            if (file.SessionExpiresAtUtc is { } expires)
            {
                writer.WriteString("sessionExpiresAtUtc", ToUtc(expires));
            }

            if (file.LostAtUtc is { } lost)
            {
                writer.WriteString("lostAtUtc", ToUtc(lost));
            }

            writer.WriteStartArray("cookies");
            foreach (var cookie in file.Cookies)
            {
                writer.WriteStartObject();
                writer.WriteString("name", cookie.Name);
                writer.WriteString("value", cookie.Value);
                writer.WriteString("domain", cookie.Domain);
                writer.WriteString("path", cookie.Path);
                writer.WriteNumber("expires", cookie.Expires);
                writer.WriteBoolean("httpOnly", cookie.HttpOnly);
                writer.WriteBoolean("secure", cookie.Secure);
                writer.WriteString("sameSite", cookie.SameSite);
                writer.WriteEndObject();
            }

            writer.WriteEndArray();
            writer.WriteEndObject();
        }

        return stream.ToArray();
    }

    /// <summary>The expiry of a cookie as UTC, or null for a session cookie (Playwright's <c>-1</c>) or an unusable value.</summary>
    public static DateTime? ExpiryOf(TwitchSessionCookie cookie)
    {
        ArgumentNullException.ThrowIfNull(cookie);
        if (!double.IsFinite(cookie.Expires) || cookie.Expires <= 0 || cookie.Expires > 253_402_300_799)
        {
            return null;
        }

        return DateTimeOffset.FromUnixTimeMilliseconds((long)Math.Floor(cookie.Expires * 1000)).UtcDateTime;
    }

    private static TwitchSessionFileReadResult Read(JsonElement root, DateTime nowUtc)
    {
        JsonElement list;
        DateTime? reported = null;
        switch (root.ValueKind)
        {
            case JsonValueKind.Array:
                list = root;
                break;
            case JsonValueKind.Object:
                if (!root.TryGetProperty("format", out var format) || format.ValueKind != JsonValueKind.Number
                    || !format.TryGetInt32(out var version) || version != FormatVersion
                    || !root.TryGetProperty("cookies", out list) || list.ValueKind != JsonValueKind.Array)
                {
                    return TwitchSessionFileReadResult.Malformed(TwitchSessionFileProblem.InvalidShape);
                }

                if (root.TryGetProperty("lostAtUtc", out var lostAt))
                {
                    return ReadInstant(lostAt) is { } lost
                        ? TwitchSessionFileReadResult.Lost(new TwitchSessionFile([], null, lost))
                        : TwitchSessionFileReadResult.Malformed(TwitchSessionFileProblem.InvalidShape);
                }

                if (root.TryGetProperty("sessionExpiresAtUtc", out var expiresAt))
                {
                    if (ReadInstant(expiresAt) is not { } value)
                    {
                        return TwitchSessionFileReadResult.Malformed(TwitchSessionFileProblem.InvalidShape);
                    }

                    reported = value;
                }

                break;
            default:
                return TwitchSessionFileReadResult.Malformed(TwitchSessionFileProblem.InvalidShape);
        }

        var cookies = new List<TwitchSessionCookie>();
        foreach (var entry in list.EnumerateArray())
        {
            if (ReadCookie(entry) is not { } cookie)
            {
                return TwitchSessionFileReadResult.Malformed(TwitchSessionFileProblem.InvalidCookie);
            }

            if (!IsUnderTwitch(cookie.Domain))
            {
                return TwitchSessionFileReadResult.Malformed(TwitchSessionFileProblem.ForeignDomain);
            }

            cookies.Add(cookie);
        }

        var required = new List<TwitchSessionCookie>();
        foreach (var name in RequiredNames)
        {
            var match = cookies.Where(c => c.Name == name).ToList();
            var problem = match.Count switch
            {
                0 => TwitchSessionFileProblem.RequiredMissing,
                > 1 => TwitchSessionFileProblem.RequiredDuplicate,
                _ when match[0].Domain != RequiredDomain => TwitchSessionFileProblem.ForeignDomain,
                _ when match[0].Value.Length == 0 => TwitchSessionFileProblem.RequiredEmpty,
                _ when ExpiryOf(match[0]) is not { } expires || expires <= nowUtc => TwitchSessionFileProblem.RequiredExpired,
                _ => (TwitchSessionFileProblem?)null,
            };
            if (problem is { } found)
            {
                return TwitchSessionFileReadResult.Malformed(found);
            }

            required.Add(match[0]);
        }

        var conservative = ConservativeExpiry(required)!.Value;
        if (reported is { } metadata && metadata < conservative)
        {
            conservative = metadata;
        }

        return TwitchSessionFileReadResult.Valid(new TwitchSessionFile(required, conservative, null));
    }

    // Every attribute of Playwright's cookies() shape, with its JSON type; null for anything else.
    private static TwitchSessionCookie? ReadCookie(JsonElement entry)
    {
        if (entry.ValueKind != JsonValueKind.Object
            || ReadString(entry, "name") is not { Length: > 0 } name
            || ReadString(entry, "value") is not { } value
            || ReadString(entry, "domain") is not { Length: > 0 } domain
            || ReadString(entry, "path") is not { } path || !path.StartsWith('/')
            || !entry.TryGetProperty("expires", out var expires) || expires.ValueKind != JsonValueKind.Number
            || !expires.TryGetDouble(out var expiresValue) || !double.IsFinite(expiresValue)
            || ReadBool(entry, "httpOnly") is not { } httpOnly
            || ReadBool(entry, "secure") is not { } secure
            || ReadString(entry, "sameSite") is not { } sameSite || !SameSiteValues.Contains(sameSite))
        {
            return null;
        }

        return new TwitchSessionCookie(name, value, domain, path, expiresValue, httpOnly, secure, sameSite);
    }

    private static string? ReadString(JsonElement entry, string property) =>
        entry.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static bool? ReadBool(JsonElement entry, string property) =>
        entry.TryGetProperty(property, out var value) && value.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? value.GetBoolean()
            : null;

    private static DateTime? ReadInstant(JsonElement value) =>
        value.ValueKind == JsonValueKind.String
        && DateTime.TryParse(value.GetString(), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var instant)
            ? DateTime.SpecifyKind(instant, DateTimeKind.Utc)
            : null;

    private static bool IsUnderTwitch(string domain)
    {
        var bare = domain.StartsWith('.') ? domain[1..] : domain;
        return string.Equals(bare, TwitchDomain, StringComparison.OrdinalIgnoreCase)
            || bare.EndsWith("." + TwitchDomain, StringComparison.OrdinalIgnoreCase);
    }

    // The earliest expiry of the required cookies present; null when one of them has none (a session cookie).
    private static DateTime? ConservativeExpiry(IReadOnlyCollection<TwitchSessionCookie> cookies)
    {
        DateTime? earliest = null;
        foreach (var cookie in cookies)
        {
            if (ExpiryOf(cookie) is not { } expires)
            {
                return null;
            }

            earliest = earliest is { } current && current <= expires ? current : expires;
        }

        return earliest;
    }

    private static string ToUtc(DateTime instant) =>
        DateTime.SpecifyKind(instant.Kind == DateTimeKind.Local ? instant.ToUniversalTime() : instant, DateTimeKind.Utc)
            .ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture);
}

/// <summary>
/// One cookie in the shape of Playwright's <c>cookies()</c>. A class with its own <see cref="ToString"/>, so no generated
/// member ever prints the value.
/// </summary>
public sealed class TwitchSessionCookie(
    string name, string value, string domain, string path, double expires, bool httpOnly, bool secure, string sameSite)
{
    public string Name { get; } = name;

    /// <summary>The secret part. Never logged.</summary>
    public string Value { get; } = value;

    public string Domain { get; } = domain;

    public string Path { get; } = path;

    /// <summary>Unix seconds as Playwright gives them; <c>-1</c> for a session cookie.</summary>
    public double Expires { get; } = expires;

    public bool HttpOnly { get; } = httpOnly;

    public bool Secure { get; } = secure;

    /// <summary><c>Strict</c>, <c>Lax</c> or <c>None</c>.</summary>
    public string SameSite { get; } = sameSite;

    public override string ToString() => $"cookie {Name} ({Domain})";
}

/// <summary>A checked session file: the required cookies, the conservative expiry, or the mark of a lost session.</summary>
/// <param name="Cookies">Only the required names, with all attributes.</param>
/// <param name="SessionExpiresAtUtc">The conservative expiry reported to the API (spec 18.2); null when lost.</param>
/// <param name="LostAtUtc">When a run found a required cookie deleted; null otherwise.</param>
public sealed record TwitchSessionFile(IReadOnlyList<TwitchSessionCookie> Cookies, DateTime? SessionExpiresAtUtc, DateTime? LostAtUtc);

/// <summary>The state a session file reads as; the values the renewer reports as <c>TwitchSessionStates</c>.</summary>
public enum TwitchSessionFileState
{
    Valid,
    Malformed,
    Lost,
}

/// <summary>Why a session file is malformed. Codes for a log line; none names a value.</summary>
public enum TwitchSessionFileProblem
{
    Missing,
    TooLarge,
    NotJson,
    InvalidShape,
    InvalidCookie,
    ForeignDomain,
    RequiredMissing,
    RequiredDuplicate,
    RequiredEmpty,
    RequiredExpired,

    /// <summary>The file exists but cannot be read (permissions, I/O error); treated like an invalid file.</summary>
    Unreadable,
}

/// <summary>What <see cref="TwitchSessionCookieSet.Parse"/> found.</summary>
public sealed record TwitchSessionFileReadResult(TwitchSessionFileState State, TwitchSessionFile? File, TwitchSessionFileProblem? Problem)
{
    public static TwitchSessionFileReadResult Valid(TwitchSessionFile file) => new(TwitchSessionFileState.Valid, file, null);

    public static TwitchSessionFileReadResult Lost(TwitchSessionFile file) => new(TwitchSessionFileState.Lost, file, null);

    public static TwitchSessionFileReadResult Malformed(TwitchSessionFileProblem problem) => new(TwitchSessionFileState.Malformed, null, problem);
}

/// <summary>The helper's export: the file bytes and their conservative expiry, or the reason nothing may be written.</summary>
public sealed record TwitchSessionExport(byte[]? Content, DateTime? SessionExpiresAtUtc, TwitchSessionFileProblem? Problem)
{
    public override string ToString() => Content is null ? $"export failed ({Problem})" : $"export ({Content.Length} bytes)";
}

/// <summary>What <see cref="TwitchSessionCookieSet.MergeAfterRun"/> decided: the state and the file to write back.</summary>
public sealed record TwitchSessionMerge(TwitchSessionFileState State, TwitchSessionFile File);
