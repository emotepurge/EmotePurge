using Microsoft.Playwright;
using Xunit;
using static EmotePurge.BotAccountRenewer.Tests.SessionCookieFixtures;

namespace EmotePurge.BotAccountRenewer.Tests;

// The browser's fixed settings (spec 18.4, 18.6, G0b): sandbox on, an environment of HOME and TMPDIR only, no argument
// that could carry a secret or switch the sandbox off, the host list and the aborted resource types.
public class RenewerBrowserPolicyTests
{
    [Fact]
    public void LaunchOptions_SandboxOn_EmptyEnvironment_NoArguments()
    {
        var options = RenewerBrowserPolicy.LaunchOptions("/tmp");

        Assert.True(options.Headless);
        Assert.True(options.ChromiumSandbox);
        Assert.Equal(["HOME", "TMPDIR"], options.Env!.Select(p => p.Key).Order(StringComparer.Ordinal));
        Assert.All(options.Env!, p => Assert.Equal("/tmp", p.Value));
        Assert.Empty(options.Args!);
        Assert.Null(options.ExecutablePath);
        Assert.Null(options.Channel);
        Assert.Null(options.TracesDir);
        Assert.Null(options.DownloadsPath);
    }

    [Fact]
    public void LaunchOptions_CarryNothingOfTheProcessEnvironment()
    {
        Environment.SetEnvironmentVariable("BotAccountRenewer__Secret", "process-secret-for-test");
        try
        {
            var options = RenewerBrowserPolicy.LaunchOptions("/tmp");

            Assert.DoesNotContain(options.Env!, pair => pair.Value.Contains("process-secret-for-test", StringComparison.Ordinal));
            Assert.Equal(2, options.Env!.Count());
        }
        finally
        {
            Environment.SetEnvironmentVariable("BotAccountRenewer__Secret", null);
        }
    }

    [Fact]
    public void ContextOptions_EnUs_RealMajorVersion_NoRecording_ServiceWorkersBlocked()
    {
        var options = RenewerBrowserPolicy.ContextOptions("153.0.8010.12");

        Assert.Equal("en-US", options.Locale);
        Assert.Contains("Chrome/153.0.0.0", options.UserAgent, StringComparison.Ordinal);
        Assert.DoesNotContain("Headless", options.UserAgent, StringComparison.Ordinal);
        Assert.Equal(ServiceWorkerPolicy.Block, options.ServiceWorkers);
        Assert.Null(options.RecordHarPath);
        Assert.Null(options.RecordVideoDir);
        Assert.Null(options.StorageStatePath);
        Assert.Null(options.StorageState);
    }

    [Theory]
    [InlineData("153.0.1", "153")]
    [InlineData("garbage", "153")]
    [InlineData("", "153")]
    [InlineData("160.1", "160")]
    public void MajorVersion(string version, string expected)
    {
        Assert.Equal(expected, RenewerBrowserPolicy.MajorVersion(version));
    }

    [Theory]
    [InlineData("https://7tv.app/", "document", true)]
    [InlineData("https://api.7tv.app/v4/auth/login?platform=twitch", "document", true)]
    [InlineData("https://7tv.app/assets/app.js", "script", true)]
    [InlineData("https://id.twitch.tv/oauth2/authorize", "document", true)]
    [InlineData("https://www.twitch.tv/login", "document", true)]
    [InlineData("https://auth.twitch.tv/authorize", "document", true)]
    [InlineData("https://assets.twitch.tv/a.js", "script", true)]
    [InlineData("https://cdn.7tv.app/emote/1x.webp", "image", false)]
    [InlineData("https://7tv.app/font.woff2", "font", false)]
    [InlineData("https://7tv.app/clip.mp4", "media", false)]
    [InlineData("https://www.googletagmanager.com/gtm.js", "script", false)]
    [InlineData("https://gql.twitch.tv/gql", "fetch", false)]
    [InlineData("https://k.twitchcdn.net/fp", "document", false)]
    [InlineData("https://evil7tv.app/", "document", false)]
    [InlineData("https://7tv.app.evil.example/", "document", false)]
    [InlineData("http://7tv.app/", "document", false)]
    [InlineData("https://192.168.1.1/", "document", false)]
    [InlineData("not a url", "document", false)]
    public void HostList_AndAbortedTypes(string address, string type, bool allowed)
    {
        Assert.Equal(allowed, RenewerBrowserPolicy.IsAllowed(address, type));
    }

    [Theory]
    [InlineData("net::ERR_NAME_NOT_RESOLVED", true)]
    [InlineData("net::ERR_CONNECTION_REFUSED", true)]
    [InlineData("net::ERR_INTERNET_DISCONNECTED", true)]
    [InlineData("net::ERR_TIMED_OUT", true)]
    [InlineData("net::ERR_CERT_AUTHORITY_INVALID", true)]
    [InlineData("net::ERR_FAILED", false)]
    [InlineData("net::ERR_ABORTED", false)]
    [InlineData(null, false)]
    public void NetworkFailure(string? error, bool expected)
    {
        Assert.Equal(expected, RenewerBrowserPolicy.IsNetworkFailure(error));
    }

    [Theory]
    [InlineData("Strict", SameSiteAttribute.Strict)]
    [InlineData("Lax", SameSiteAttribute.Lax)]
    [InlineData("None", SameSiteAttribute.None)]
    public void Cookies_RoundTripThroughPlaywrightsForm_WithEveryAttribute(string sameSite, SameSiteAttribute expected)
    {
        var cookie = Persistent(sameSite: sameSite);

        var playwright = Assert.Single(RenewerBrowserPolicy.ToPlaywright([cookie]));
        Assert.Equal((cookie.Name, cookie.Value, cookie.Domain, cookie.Path, true, true, expected), (playwright.Name, playwright.Value, playwright.Domain, playwright.Path, playwright.HttpOnly!.Value, playwright.Secure!.Value, playwright.SameSite!.Value));
        Assert.Equal((float)cookie.Expires, playwright.Expires);

        var back = RenewerBrowserPolicy.FromPlaywright(new BrowserContextCookiesResult
        {
            Name = playwright.Name,
            Value = playwright.Value,
            Domain = playwright.Domain!,
            Path = playwright.Path!,
            Expires = playwright.Expires!.Value,
            HttpOnly = true,
            Secure = true,
            SameSite = expected,
        });
        Assert.Equal((cookie.Name, cookie.Value, cookie.Domain, cookie.Path, sameSite), (back.Name, back.Value, back.Domain, back.Path, back.SameSite));
    }
}
