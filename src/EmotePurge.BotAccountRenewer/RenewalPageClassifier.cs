using System.Net;
using System.Text.RegularExpressions;
using EmotePurge.Core.Services;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// The error classes of a login run, decided by positive page markers only (plan #487 2.13, spec 18.4, AK112). An address
/// alone or a waiting time alone never decides on a definite class. Pure: the driver hands in what the page shows (its
/// location without query, the serialised DOM, whether the token is present) and what happened to the navigation; the
/// same code runs against the sanitised test pages.
/// <para>
/// <b>Marker table</b>, source: <c>docs/nachtlaeufe/live-487-renewal-probe-2026-11-28.md</c>, section R3
/// "Seitenmerkmale (positiv)" (gate G0b, 2026-11-28, locale <c>en-US</c>):
/// </para>
/// <list type="table">
/// <item><term>token</term><description>host <c>7tv.app</c> and <c>localStorage["7tv-token"]</c> present.</description></item>
/// <item><term><c>twitch_login_required</c></term><description><c>www.twitch.tv/login</c> with <c>input#login-username</c>
/// and <c>[data-a-target="passport-login-button"]</c>.</description></item>
/// <item><term><c>consent_required</c></term><description><c>auth.twitch.tv/authorize</c> with the title "Twitch Auth" and a
/// button "Authorize" (text only, no <c>data-a-target</c>; observed with <c>force_verify=true</c>, provisional until
/// R6).</description></item>
/// <item><term><c>challenge_required</c></term><description>a Twitch page with a captcha frame or a verification-code
/// field. <b>Not observed</b> in G0b (open until R4 to R7): prepared after spec 18.4, provisional.</description></item>
/// <item><term><c>callback_without_token</c></term><description><c>7tv.app/login/callback</c> reached, no token by the end
/// of the budget.</description></item>
/// <item><term><c>unexpected_page</c></term><description>a loaded page outside the login flow without a marker, or a main
/// frame navigation the host list blocked.</description></item>
/// <item><term><c>unavailable</c></term><description>network, DNS or a 5xx on the main frame (also a crashed or killed
/// browser, decided by the driver).</description></item>
/// <item><term><c>navigation_timeout</c></term><description>the budget ran out on a page of the flow without a marker — a
/// slow consent page without its button is this, never <c>consent_required</c>.</description></item>
/// </list>
/// </summary>
public static partial class RenewalPageClassifier
{
    /// <summary>7TV's website, opened first (the referrer of the login address).</summary>
    public const string StartAddress = "https://7tv.app/";

    /// <summary>7TV's login address (probe G0b); <c>return_to</c> stays on 7tv.app.</summary>
    public const string LoginAddress = "https://api.7tv.app/v4/auth/login?platform=twitch&return_to=%2F";

    private const string SevenTvHost = "7tv.app";
    private const string CallbackPath = "/login/callback";

    // Pages of the login flow on which a marker may still appear: the budget, not the page, ends a wait there.
    private static readonly (string Host, string Path)[] FlowPages =
    [
        (SevenTvHost, "/"),
        (SevenTvHost, CallbackPath),
        ("api.7tv.app", "/v4/auth/login"),
        ("id.twitch.tv", "/oauth2/authorize"),
        ("www.twitch.tv", "/login"),
        ("auth.twitch.tv", "/authorize"),
    ];

    private static readonly string[] TwitchHosts = ["www.twitch.tv", "id.twitch.tv", "auth.twitch.tv", "passport.twitch.tv"];

    private static readonly string[] CaptchaFrameHints = ["arkoselabs", "funcaptcha", "hcaptcha", "recaptcha", "captcha"];

    /// <summary>
    /// The verdict for what the page shows now, or null to keep waiting. With <paramref name="budgetExhausted"/> it never
    /// returns null.
    /// </summary>
    public static RenewalPageVerdict? Decide(RenewalPageSnapshot page, RenewalRunTrace trace, bool budgetExhausted)
    {
        ArgumentNullException.ThrowIfNull(page);
        ArgumentNullException.ThrowIfNull(trace);
        if (ClassifyMarkers(page) is { } marked)
        {
            return marked;
        }

        if (trace.NetworkError || trace.ServerError || trace.BrowserGone || trace.OutOfSharedMemory)
        {
            return RenewalPageVerdict.Error(BotAccountRenewalCodes.Unavailable);
        }

        if (trace.BlockedNavigation)
        {
            return RenewalPageVerdict.Error(BotAccountRenewalCodes.UnexpectedPage);
        }

        if (!budgetExhausted)
        {
            return null;
        }

        if (trace.CallbackSeen)
        {
            return RenewalPageVerdict.Error(BotAccountRenewalCodes.CallbackWithoutToken);
        }

        return trace.LocationLoaded && page.Location is { } location && !IsFlowPage(location)
            ? RenewalPageVerdict.Error(BotAccountRenewalCodes.UnexpectedPage)
            : RenewalPageVerdict.Error(BotAccountRenewalCodes.NavigationTimeout);
    }

    /// <summary>The positive markers of the table alone; null when none is present.</summary>
    public static RenewalPageVerdict? ClassifyMarkers(RenewalPageSnapshot page)
    {
        ArgumentNullException.ThrowIfNull(page);
        if (page.Location is not { } location)
        {
            return null;
        }

        var host = location.Host;
        var path = location.AbsolutePath;
        if (host == SevenTvHost && page.TokenPresent)
        {
            return RenewalPageVerdict.TokenFound;
        }

        var html = page.Html ?? string.Empty;
        if (host == "www.twitch.tv" && path.StartsWith("/login", StringComparison.Ordinal)
            && LoginUsernameInput().IsMatch(html) && PassportLoginButton().IsMatch(html))
        {
            return RenewalPageVerdict.Error(BotAccountRenewalCodes.TwitchLoginRequired);
        }

        if (host == "auth.twitch.tv" && path == "/authorize"
            && Title(html).Contains("Twitch Auth", StringComparison.Ordinal)
            && ButtonTexts(html).Contains("Authorize", StringComparer.Ordinal))
        {
            return RenewalPageVerdict.Error(BotAccountRenewalCodes.ConsentRequired);
        }

        if (TwitchHosts.Contains(host, StringComparer.Ordinal) && HasChallenge(html))
        {
            return RenewalPageVerdict.Error(BotAccountRenewalCodes.ChallengeRequired);
        }

        return null;
    }

    /// <summary>A location for a log line: host and path, never the query (the callback carries the OAuth <c>code</c>) or fragment.</summary>
    public static string ForLog(Uri? location) =>
        location is null ? "(none)" : location.IsAbsoluteUri ? location.Host + location.AbsolutePath : "(relative)";

    internal static bool IsFlowPage(Uri location) =>
        location.Scheme == "about"
        || FlowPages.Any(p => p.Host == location.Host && string.Equals(p.Path, location.AbsolutePath.TrimEnd('/') is { Length: > 0 } trimmed ? trimmed : "/", StringComparison.Ordinal));

    internal static string Title(string html) =>
        TitleElement().Match(html) is { Success: true } match ? Normalize(match.Groups[1].Value) : string.Empty;

    internal static IReadOnlyList<string> ButtonTexts(string html) =>
        [.. ButtonElement().Matches(html).Select(m => Normalize(TagPattern().Replace(m.Groups[1].Value, " "))).Where(t => t.Length is > 0 and <= 30)];

    private static bool HasChallenge(string html) =>
        VerificationCodeField().IsMatch(html)
        || FrameSource().Matches(html).Any(m => CaptchaFrameHints.Any(h => m.Groups[1].Value.Contains(h, StringComparison.OrdinalIgnoreCase)));

    private static string Normalize(string text) => Whitespace().Replace(WebUtility.HtmlDecode(text), " ").Trim();

    [GeneratedRegex("""<input\b[^>]*\bid\s*=\s*["']login-username["']""", RegexOptions.IgnoreCase, matchTimeoutMilliseconds: 1000)]
    private static partial Regex LoginUsernameInput();

    [GeneratedRegex("""\bdata-a-target\s*=\s*["']passport-login-button["']""", RegexOptions.IgnoreCase, matchTimeoutMilliseconds: 1000)]
    private static partial Regex PassportLoginButton();

    [GeneratedRegex("""\bdata-a-target\s*=\s*["'][^"']*verification-code[^"']*["']""", RegexOptions.IgnoreCase, matchTimeoutMilliseconds: 1000)]
    private static partial Regex VerificationCodeField();

    [GeneratedRegex("""<iframe\b[^>]*\bsrc\s*=\s*["']([^"']*)["']""", RegexOptions.IgnoreCase, matchTimeoutMilliseconds: 1000)]
    private static partial Regex FrameSource();

    [GeneratedRegex("<title[^>]*>(.*?)</title>", RegexOptions.IgnoreCase | RegexOptions.Singleline, matchTimeoutMilliseconds: 1000)]
    private static partial Regex TitleElement();

    [GeneratedRegex("<button\\b[^>]*>(.*?)</button>", RegexOptions.IgnoreCase | RegexOptions.Singleline, matchTimeoutMilliseconds: 1000)]
    private static partial Regex ButtonElement();

    [GeneratedRegex("<[^>]+>", RegexOptions.None, matchTimeoutMilliseconds: 1000)]
    private static partial Regex TagPattern();

    [GeneratedRegex("\\s+", RegexOptions.None, matchTimeoutMilliseconds: 1000)]
    private static partial Regex Whitespace();
}

/// <summary>What the page shows at one moment, as the driver reads it.</summary>
/// <param name="Location">The main frame's address (only host and path are ever used); null before any navigation.</param>
/// <param name="Html">The serialised DOM; only read for the Twitch markers.</param>
/// <param name="TokenPresent">Whether <c>localStorage["7tv-token"]</c> holds a value; the value itself is not part of this.</param>
public sealed record RenewalPageSnapshot(Uri? Location, string? Html, bool TokenPresent)
{
    public override string ToString() => $"page {RenewalPageClassifier.ForLog(Location)}";
}

/// <summary>What happened to the main frame's navigations during the run.</summary>
/// <param name="LocationLoaded">The current document fired its load event.</param>
/// <param name="CallbackSeen"><c>7tv.app/login/callback</c> was reached.</param>
/// <param name="BlockedNavigation">A main frame navigation went off the host list: its first address was aborted by the route
/// handler, or a redirect hop led off the list (the route handler never sees redirect hops; the driver records them from
/// the request event and Chromium's resolver rules fail them, see <see cref="RenewerBrowserPolicy.HostResolverRules"/>).</param>
/// <param name="ServerError">A main frame document answered with a 5xx.</param>
/// <param name="NetworkError">A main frame navigation failed in the network (DNS, connection, TLS).</param>
/// <param name="BrowserGone">The page crashed or the browser went away before the budget ended (e.g. the memory limit).</param>
/// <param name="OutOfSharedMemory">A script, document or fetch request failed with <c>net::ERR_INSUFFICIENT_RESOURCES</c>: the
/// browser's shared memory (Playwright keeps it in <c>TMPDIR</c>, i.e. the container's <c>/tmp</c>) is full, so the page
/// can never boot and waiting out the budget would only book a misleading <c>callback_without_token</c>.</param>
public sealed record RenewalRunTrace(
    bool LocationLoaded = false,
    bool CallbackSeen = false,
    bool BlockedNavigation = false,
    bool ServerError = false,
    bool NetworkError = false,
    bool BrowserGone = false,
    bool OutOfSharedMemory = false);

/// <summary>The classifier's verdict: the token was found, or an error code.</summary>
public sealed record RenewalPageVerdict(bool IsToken, string? ErrorCode)
{
    public static RenewalPageVerdict TokenFound { get; } = new(true, null);

    public static RenewalPageVerdict Error(string code) => new(false, code);
}
