using EmotePurge.Core.Services;
using Xunit;

namespace EmotePurge.BotAccountRenewer.Tests;

// AK112: every error class at a sanitised test page, by its positive marker only. The driver hands the classifier the
// location, the serialised DOM and the token flag; these tests hand it the same from the files under Pages/.
public class RenewalPageClassifierTests
{
    private static readonly RenewalRunTrace Quiet = new();

    [Fact]
    public void TokenOn7tvApp_IsSuccess()
    {
        var page = Page("https://7tv.app/", "seventv-callback.html", tokenPresent: true);

        Assert.True(Decide(page)!.IsToken);
    }

    [Fact]
    public void TokenFlagElsewhere_IsNoVerdict()
    {
        var page = Page("https://www.twitch.tv/", "twitch-home.html", tokenPresent: true);

        Assert.Null(Decide(page));
    }

    [Fact]
    public void LoginPage_IsTwitchLoginRequired()
    {
        Assert.Equal(BotAccountRenewalCodes.TwitchLoginRequired, Decide(Page("https://www.twitch.tv/login", "twitch-login.html"))!.ErrorCode);
    }

    [Fact]
    public void LoginPage_WithQueryInTheAddress_IsStillRecognised()
    {
        var page = Page("https://www.twitch.tv/login?client_id=x&redirect=y", "twitch-login.html");

        Assert.Equal(BotAccountRenewalCodes.TwitchLoginRequired, Decide(page)!.ErrorCode);
    }

    [Fact]
    public void LoginPage_StillRendering_IsNoVerdictYet()
    {
        Assert.Null(Decide(Page("https://www.twitch.tv/login", "twitch-login-rendering.html")));
    }

    [Theory]
    [InlineData("https://auth.twitch.tv/authorize")]
    [InlineData("https://7tv.app/login")]
    public void LoginMarkers_OnAnotherAddress_AreNoVerdict(string address)
    {
        // The address alone never decides, and neither does the content alone.
        Assert.Null(Decide(Page(address, "twitch-login.html")));
    }

    [Fact]
    public void TheLoginAddressWithoutItsMarkers_IsNoVerdict()
    {
        Assert.Null(Decide(new RenewalPageSnapshot(new Uri("https://www.twitch.tv/login"), "<html><title>Log In - Twitch</title></html>", false)));
    }

    [Fact]
    public void ConsentPage_IsConsentRequired()
    {
        Assert.Equal(BotAccountRenewalCodes.ConsentRequired, Decide(Page("https://auth.twitch.tv/authorize", "twitch-consent.html"))!.ErrorCode);
    }

    [Fact]
    public void ConsentMarkers_OnAnotherHost_AreNoVerdict()
    {
        Assert.Null(Decide(Page("https://www.twitch.tv/authorize", "twitch-consent.html")));
    }

    [Fact]
    public void SlowConsentPage_WithoutItsButton_WaitsAndEndsAsNavigationTimeout_NotConsentRequired()
    {
        var page = Page("https://auth.twitch.tv/authorize", "twitch-consent-slow.html");
        var loaded = new RenewalRunTrace(LocationLoaded: true);

        Assert.Null(RenewalPageClassifier.Decide(page, loaded, budgetExhausted: false));
        Assert.Equal(BotAccountRenewalCodes.NavigationTimeout, RenewalPageClassifier.Decide(page, loaded, budgetExhausted: true)!.ErrorCode);
    }

    [Theory]
    [InlineData("https://www.twitch.tv/login", "twitch-device-verification.html")]
    [InlineData("https://id.twitch.tv/oauth2/authorize", "twitch-captcha.html")]
    public void ChallengePages_AreChallengeRequired(string address, string file)
    {
        Assert.Equal(BotAccountRenewalCodes.ChallengeRequired, Decide(Page(address, file))!.ErrorCode);
    }

    [Fact]
    public void ChallengeMarkers_OffTwitch_AreNoVerdict()
    {
        Assert.Null(Decide(Page("https://7tv.app/", "twitch-captcha.html")));
    }

    [Fact]
    public void CallbackWithoutToken_EndsAsCallbackWithoutToken_OnlyAtTheBudget()
    {
        var page = Page("https://7tv.app/login/callback", "seventv-callback.html");
        var trace = new RenewalRunTrace(LocationLoaded: true, CallbackSeen: true);

        Assert.Null(RenewalPageClassifier.Decide(page, trace, budgetExhausted: false));
        Assert.Equal(BotAccountRenewalCodes.CallbackWithoutToken, RenewalPageClassifier.Decide(page, trace, budgetExhausted: true)!.ErrorCode);
    }

    [Fact]
    public void ALoadedPageOutsideTheFlow_IsUnexpectedPage_AtTheBudget()
    {
        var page = Page("https://www.twitch.tv/", "twitch-home.html");

        Assert.Equal(
            BotAccountRenewalCodes.UnexpectedPage,
            RenewalPageClassifier.Decide(page, new RenewalRunTrace(LocationLoaded: true), budgetExhausted: true)!.ErrorCode);
    }

    [Fact]
    public void APageOutsideTheFlowStillLoading_IsNavigationTimeout()
    {
        var page = Page("https://www.twitch.tv/", "twitch-home.html");

        Assert.Equal(BotAccountRenewalCodes.NavigationTimeout, RenewalPageClassifier.Decide(page, Quiet, budgetExhausted: true)!.ErrorCode);
    }

    [Fact]
    public void NoNavigationAtAll_IsNavigationTimeout()
    {
        Assert.Equal(
            BotAccountRenewalCodes.NavigationTimeout,
            RenewalPageClassifier.Decide(new RenewalPageSnapshot(null, null, false), Quiet, budgetExhausted: true)!.ErrorCode);
    }

    [Fact]
    public void ABlockedMainFrameNavigation_IsUnexpectedPage_AtOnce()
    {
        var verdict = RenewalPageClassifier.Decide(
            new RenewalPageSnapshot(new Uri("chrome-error://chromewebdata/"), null, false), new RenewalRunTrace(BlockedNavigation: true), budgetExhausted: false);

        Assert.Equal(BotAccountRenewalCodes.UnexpectedPage, verdict!.ErrorCode);
    }

    [Theory]
    [InlineData(true, false, false)]
    [InlineData(false, true, false)]
    [InlineData(false, false, true)]
    public void NetworkServerErrorOrALostBrowser_IsUnavailable_AtOnce(bool network, bool server, bool browserGone)
    {
        var trace = new RenewalRunTrace(ServerError: server, NetworkError: network, BrowserGone: browserGone);

        Assert.Equal(
            BotAccountRenewalCodes.Unavailable,
            RenewalPageClassifier.Decide(new RenewalPageSnapshot(null, null, false), trace, budgetExhausted: false)!.ErrorCode);
    }

    [Fact]
    public void OutOfSharedMemory_IsUnavailable_AtOnce()
    {
        var verdict = RenewalPageClassifier.Decide(
            new RenewalPageSnapshot(new Uri("https://7tv.app/login/callback"), null, false),
            new RenewalRunTrace(LocationLoaded: true, CallbackSeen: true, OutOfSharedMemory: true),
            budgetExhausted: false);

        Assert.Equal(BotAccountRenewalCodes.Unavailable, verdict!.ErrorCode);
    }

    [Fact]
    public void AMarker_WinsOverATraceFlag()
    {
        var verdict = RenewalPageClassifier.Decide(
            Page("https://www.twitch.tv/login", "twitch-login.html"), new RenewalRunTrace(BlockedNavigation: true), budgetExhausted: false);

        Assert.Equal(BotAccountRenewalCodes.TwitchLoginRequired, verdict!.ErrorCode);
    }

    [Fact]
    public void EveryVerdictCode_IsOneTheRenewerMayReport()
    {
        var codes = new[]
        {
            Decide(Page("https://www.twitch.tv/login", "twitch-login.html"))!.ErrorCode,
            Decide(Page("https://auth.twitch.tv/authorize", "twitch-consent.html"))!.ErrorCode,
            Decide(Page("https://www.twitch.tv/login", "twitch-device-verification.html"))!.ErrorCode,
            RenewalPageClassifier.Decide(new RenewalPageSnapshot(null, null, false), Quiet, true)!.ErrorCode,
            RenewalPageClassifier.Decide(new RenewalPageSnapshot(null, null, false), new RenewalRunTrace(CallbackSeen: true), true)!.ErrorCode,
            RenewalPageClassifier.Decide(new RenewalPageSnapshot(null, null, false), new RenewalRunTrace(BlockedNavigation: true), false)!.ErrorCode,
            RenewalPageClassifier.Decide(new RenewalPageSnapshot(null, null, false), new RenewalRunTrace(NetworkError: true), false)!.ErrorCode,
        };

        Assert.All(codes, code => Assert.Contains(code!, BotAccountRenewalCodes.ReportableByRenewer));
    }

    [Theory]
    [InlineData("https://7tv.app/login/callback?code=SECRET&state=abc", "7tv.app/login/callback")]
    [InlineData("https://www.twitch.tv/login#frag", "www.twitch.tv/login")]
    public void ForLog_DropsQueryAndFragment(string address, string expected)
    {
        Assert.Equal(expected, RenewalPageClassifier.ForLog(new Uri(address)));
    }

    [Fact]
    public void ForLog_WithoutLocation_SaysSo()
    {
        Assert.Equal("(none)", RenewalPageClassifier.ForLog(null));
    }

    [Fact]
    public void ButtonTexts_StripNestedTagsAndWhitespace()
    {
        var html = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Pages", "twitch-consent.html"));

        Assert.Equal(["Cancel", "Authorize"], RenewalPageClassifier.ButtonTexts(html));
        Assert.Equal("Twitch Auth", RenewalPageClassifier.Title(html));
    }

    [Theory]
    [InlineData("https://7tv.app/", true)]
    [InlineData("https://api.7tv.app/v4/auth/login", true)]
    [InlineData("https://id.twitch.tv/oauth2/authorize", true)]
    [InlineData("https://www.twitch.tv/login", true)]
    [InlineData("https://auth.twitch.tv/authorize/", true)]
    [InlineData("about:blank", true)]
    [InlineData("https://www.twitch.tv/", false)]
    [InlineData("https://7tv.app/emotes", false)]
    public void IsFlowPage(string address, bool expected)
    {
        Assert.Equal(expected, RenewalPageClassifier.IsFlowPage(new Uri(address)));
    }

    private static RenewalPageVerdict? Decide(RenewalPageSnapshot page) => RenewalPageClassifier.Decide(page, Quiet, budgetExhausted: false);

    private static RenewalPageSnapshot Page(string address, string file, bool tokenPresent = false) =>
        new(new Uri(address), File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Pages", file)), tokenPresent);
}
