using System.Globalization;
using System.Text;
using EmotePurge.Core.Services;

namespace EmotePurge.BotAccountRenewer.Tests;

// Fixed cookies() lists in Playwright's shape. Every value is a placeholder; none is a real session.
internal static class SessionCookieFixtures
{
    /// <summary>True when file modes cannot lock this process out (Windows, or root): permission tests skip then.</summary>
    public static bool CannotLockOut => OperatingSystem.IsWindows() || geteuid() == 0;

    [System.Runtime.InteropServices.DllImport("libc")]
    private static extern uint geteuid();

    public static readonly DateTime Now = new(2026, 11, 28, 12, 0, 0, DateTimeKind.Utc);

    public static readonly DateTime PersistentExpiry = new(2027, 5, 23, 15, 48, 1, DateTimeKind.Utc);

    public const string PersistentValue = "placeholder-persistent-value";

    public static TwitchSessionCookie Persistent(
        string value = PersistentValue, string domain = ".twitch.tv", DateTime? expires = null, string sameSite = "Lax") =>
        new("persistent", value, domain, "/", Unix(expires ?? PersistentExpiry), httpOnly: true, secure: true, sameSite);

    public static TwitchSessionCookie Other(string name, string domain = ".twitch.tv", string value = "placeholder-other") =>
        new(name, value, domain, "/", Unix(PersistentExpiry), false, true, "Lax");

    public static double Unix(DateTime instant) => new DateTimeOffset(instant).ToUnixTimeSeconds();

    // A plain cookies() list as JSON, the way G0b exported it.
    public static byte[] PlainList(params TwitchSessionCookie[] cookies)
    {
        var builder = new StringBuilder("[");
        builder.AppendJoin(',', cookies.Select(c => string.Create(
            CultureInfo.InvariantCulture,
            $$"""{"name":"{{c.Name}}","value":"{{c.Value}}","domain":"{{c.Domain}}","path":"{{c.Path}}","expires":{{c.Expires}},"httpOnly":{{(c.HttpOnly ? "true" : "false")}},"secure":{{(c.Secure ? "true" : "false")}},"sameSite":"{{c.SameSite}}"}""")));
        builder.Append(']');
        return Encoding.UTF8.GetBytes(builder.ToString());
    }

    public static byte[] ValidFile(DateTime? expires = null, DateTime? reported = null, string value = PersistentValue) =>
        TwitchSessionCookieSet.Serialize(new TwitchSessionFile([Persistent(value, expires: expires)], reported ?? expires ?? PersistentExpiry, null));

    // A JWT of the form 7TV issues: header, payload with exp/iat/sub, signature. Unsigned, for form checks only.
    public static string Jwt(string subject, DateTime issuedAt, TimeSpan lifetime)
    {
        static string Segment(string json) => Convert.ToBase64String(Encoding.UTF8.GetBytes(json)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        var iat = new DateTimeOffset(issuedAt).ToUnixTimeSeconds();
        var exp = new DateTimeOffset(issuedAt + lifetime).ToUnixTimeSeconds();
        return string.Create(CultureInfo.InvariantCulture, $$"""{{Segment("""{"alg":"HS256","typ":"JWT"}""")}}.{{Segment($$"""{"sub":"{{subject}}","iat":{{iat}},"exp":{{exp}}}""")}}.c2lnbmF0dXJl""");
    }
}
