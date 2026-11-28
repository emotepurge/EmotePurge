using EmotePurge.Core.Services;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// One login run (plan #487 2.13, spec 18.4): a fresh, non-persistent browser context with the session cookies, 7TV's
/// website and its login address, <b>no clicks and no input</b>; success as soon as a token appears on 7tv.app. The
/// browser and its process tree end within <paramref name="budget"/> in every case. The only implementation drives
/// Playwright (<c>Browser/PlaywrightTwitchSessionLoginDriver</c>) and is verified live (rule 11 and 16, like
/// <c>TwitchChatManager</c>); everything it decides is in <see cref="RenewalPageClassifier"/>.
/// </summary>
public interface ITwitchSessionLoginDriver
{
    Task<TwitchSessionLoginResult> LoginAsync(
        IReadOnlyList<TwitchSessionCookie> cookies, TimeSpan budget, CancellationToken cancellationToken = default);
}

/// <summary>
/// The outcome of a run: the JWT and the cookies the browser held afterwards, or one of the renewer's error codes
/// (<see cref="BotAccountRenewalCodes.ReportableByRenewer"/>). A class with its own <see cref="ToString"/>: the token and
/// the cookie values are never printed.
/// </summary>
public sealed class TwitchSessionLoginResult
{
    private TwitchSessionLoginResult(string? token, string? errorCode, IReadOnlyList<TwitchSessionCookie> cookiesAfterRun)
    {
        Token = token;
        ErrorCode = errorCode;
        CookiesAfterRun = cookiesAfterRun;
    }

    /// <summary>The JWT read from <c>localStorage["7tv-token"]</c>; lives only in the run's memory and its one report.</summary>
    public string? Token { get; }

    public string? ErrorCode { get; }

    /// <summary>The browser context's cookies after a successful run; empty after a failure (nothing is written back then).</summary>
    public IReadOnlyList<TwitchSessionCookie> CookiesAfterRun { get; }

    public static TwitchSessionLoginResult Succeeded(string token, IReadOnlyList<TwitchSessionCookie> cookiesAfterRun) =>
        new(token, null, cookiesAfterRun);

    public static TwitchSessionLoginResult Failed(string errorCode) => new(null, errorCode, []);

    public override string ToString() => Token is null ? $"login failed ({ErrorCode})" : "login succeeded";
}
