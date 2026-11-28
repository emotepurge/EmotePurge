using EmotePurge.Core.Services;
using Microsoft.Playwright;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// The browser's fixed settings for a login run (plan #487 2.13, spec 18.4, 18.6; gate G0b): sandbox on, an empty
/// environment, no trace, HAR, video or screenshot, the host list and the aborted resource types. Pure, so the settings
/// are pinned by tests; the driver only applies them.
/// </summary>
public static class RenewerBrowserPolicy
{
    /// <summary>The one domain whose subdomains are allowed as well (e.g. <c>api.7tv.app</c>).</summary>
    public const string AllowedSubdomainParent = "7tv.app";

    /// <summary>
    /// Hosts a request may go to (G0b protocol, R3 "Hosts aller Anfragen"): the success path needs only <c>7tv.app</c>
    /// (with subdomains, e.g. <c>api.7tv.app</c>) and <c>id.twitch.tv</c>; the error markers need the three other Twitch
    /// hosts. Everything else is aborted.
    /// </summary>
    public static readonly IReadOnlyList<string> AllowedHosts = ["7tv.app", "id.twitch.tv", "www.twitch.tv", "auth.twitch.tv", "assets.twitch.tv"];

    /// <summary>
    /// Chromium's resolver rules, built from <see cref="AllowedHosts"/> and <see cref="AllowedSubdomainParent"/>: every
    /// host resolves to nothing except the allowed ones. This governs name resolution: Playwright's route handler is called
    /// only for the first address of a redirect chain, but a redirect hop, a WebSocket or an IP literal still needs the
    /// resolver, and an off-list name or an IP literal fails there. An <c>http</c> hop to an allowed host is not stopped
    /// here; the main-frame check catches it and ends the run as <c>unexpected_page</c>. WebRTC UDP bypasses the resolver
    /// and is closed by <see cref="WebRtcPolicyArgument"/>. The same syntax Playwright itself uses for a SOCKS proxy.
    /// </summary>
    public static readonly string HostResolverRules =
        "MAP * ~NOTFOUND , " + string.Join(" , ", AllowedHosts.Append("*." + AllowedSubdomainParent).Select(host => "EXCLUDE " + host));

    /// <summary>Closes WebRTC's UDP path (no proxy is configured, so no UDP is allowed); the resolver rules do not see it.</summary>
    public const string WebRtcPolicyArgument = "--force-webrtc-ip-handling-policy=disable_non_proxied_udp";

    private static readonly string[] NetworkFailurePrefixes =
    [
        "net::ERR_NAME_NOT_RESOLVED", "net::ERR_NAME_RESOLUTION_FAILED", "net::ERR_INTERNET_DISCONNECTED", "net::ERR_CONNECTION_",
        "net::ERR_ADDRESS_UNREACHABLE", "net::ERR_NETWORK_", "net::ERR_TIMED_OUT", "net::ERR_SSL_", "net::ERR_CERT_", "net::ERR_PROXY_",
        "net::ERR_EMPTY_RESPONSE", "net::ERR_TUNNEL_CONNECTION_FAILED",
    ];

    /// <summary>Resource types aborted even on an allowed host.</summary>
    public static readonly IReadOnlySet<string> AbortedResourceTypes = new HashSet<string>(StringComparer.Ordinal) { "image", "font", "media" };

    /// <summary>
    /// Launch options: headless shell, <b>sandbox on</b> (Playwright's default is off; in the container it runs under the
    /// seccomp profile of the image, see the Dockerfile), and an environment of only <c>HOME</c> and <c>TMPDIR</c>
    /// (Playwright's default is the driver's whole environment). Two fixed arguments, the resolver rules built from the host
    /// list (<see cref="HostResolverRules"/>) and the WebRTC policy (<see cref="WebRtcPolicyArgument"/>), and nothing else, so neither a secret nor <c>--no-sandbox</c> can reach the
    /// command line.
    /// </summary>
    public static BrowserTypeLaunchOptions LaunchOptions(string temporaryDirectory) => new()
    {
        Headless = true,
        ChromiumSandbox = true,
        Env = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["HOME"] = temporaryDirectory,
            ["TMPDIR"] = temporaryDirectory,
        },
        Args = ["--host-resolver-rules=" + HostResolverRules, WebRtcPolicyArgument],
        Timeout = 30_000,
    };

    /// <summary>
    /// A fresh, non-persistent context: the real major version in the user agent (without "Headless"), locale
    /// <c>en-US</c> because the markers of the login and consent pages are text, and service workers blocked so that no
    /// request bypasses the host list.
    /// </summary>
    public static BrowserNewContextOptions ContextOptions(string browserVersion) => new()
    {
        UserAgent = $"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{MajorVersion(browserVersion)}.0.0.0 Safari/537.36",
        Locale = "en-US",
        ViewportSize = new ViewportSize { Width = 1280, Height = 800 },
        ServiceWorkers = ServiceWorkerPolicy.Block,
        AcceptDownloads = false,
    };

    /// <summary>Whether a request to <paramref name="address"/> of <paramref name="resourceType"/> may continue.</summary>
    public static bool IsAllowed(string address, string resourceType)
    {
        if (AbortedResourceTypes.Contains(resourceType) || !Uri.TryCreate(address, UriKind.Absolute, out var uri))
        {
            return false;
        }

        return uri.Scheme == Uri.UriSchemeHttps
            && (AllowedHosts.Contains(uri.Host, StringComparer.Ordinal) || uri.Host.EndsWith("." + AllowedSubdomainParent, StringComparison.Ordinal));
    }

    /// <summary>The session cookies in Playwright's form, attributes as stored.</summary>
    public static IEnumerable<Cookie> ToPlaywright(IEnumerable<TwitchSessionCookie> cookies) => cookies.Select(c => new Cookie
    {
        Name = c.Name,
        Value = c.Value,
        Domain = c.Domain,
        Path = c.Path,
        Expires = c.Expires > 0 ? (float)c.Expires : -1,
        HttpOnly = c.HttpOnly,
        Secure = c.Secure,
        SameSite = c.SameSite switch
        {
            "Strict" => SameSiteAttribute.Strict,
            "None" => SameSiteAttribute.None,
            _ => SameSiteAttribute.Lax,
        },
    });

    /// <summary>A browser cookie back in the file's form.</summary>
    public static TwitchSessionCookie FromPlaywright(BrowserContextCookiesResult cookie) => new(
        cookie.Name,
        cookie.Value,
        cookie.Domain,
        cookie.Path,
        cookie.Expires,
        cookie.HttpOnly,
        cookie.Secure,
        cookie.SameSite switch
        {
            SameSiteAttribute.Strict => "Strict",
            SameSiteAttribute.None => "None",
            _ => "Lax",
        });

    /// <summary>
    /// Whether a failed main frame request failed in the network (Chromium's <c>net::</c> error text), as opposed to an
    /// abort by the host list (<c>net::ERR_FAILED</c>, <c>net::ERR_ABORTED</c>) or a navigation that replaced it.
    /// </summary>
    public static bool IsNetworkFailure(string? errorText) =>
        errorText is not null && NetworkFailurePrefixes.Any(p => errorText.Contains(p, StringComparison.Ordinal));

    /// <summary>
    /// Whether a failed main frame request counts as a network failure: only on an allowed host. Off the list, the
    /// resolver rules fail the request with a name error on purpose; that is a blocked navigation, not an outage.
    /// </summary>
    public static bool IsNetworkFailureOnAllowedHost(string address, string resourceType, string? errorText) =>
        IsAllowed(address, resourceType) && IsNetworkFailure(errorText);

    /// <summary>
    /// Whether a failed request means the browser's shared memory is full: a script, document or fetch request that failed
    /// with <c>net::ERR_INSUFFICIENT_RESOURCES</c> (images, fonts and media are aborted by the host list anyway). Any host:
    /// the cause is local, whatever the address. Decided when the request fails: only once the callback page has been
    /// reached or when the failed request is itself a main-frame navigation, so a start-page script that fails earlier
    /// does not end a run that could still succeed.
    /// </summary>
    public static bool IsOutOfSharedMemory(string resourceType, string? errorText, bool callbackSeen, bool isMainFrameNavigation) =>
        errorText is not null
        && errorText.Contains("ERR_INSUFFICIENT_RESOURCES", StringComparison.Ordinal)
        && (resourceType is "script" or "document" or "fetch" or "xhr")
        && (callbackSeen || isMainFrameNavigation);

    internal static string MajorVersion(string browserVersion)
    {
        var major = browserVersion.Split('.')[0];
        return major.Length > 0 && major.All(char.IsAsciiDigit) ? major : "153";
    }
}
