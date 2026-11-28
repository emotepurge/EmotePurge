using Microsoft.Playwright;
using Xunit;
using static EmotePurge.BotAccountRenewer.Tests.SessionCookieFixtures;

namespace EmotePurge.BotAccountRenewer.Tests;

// The browser's fixed settings (spec 18.4, 18.6, G0b): sandbox on, an environment of HOME and TMPDIR only, one fixed
// argument (the resolver rules from the host list) and none that could carry a secret or switch the sandbox off, the host
// list and the aborted resource types.
public class RenewerBrowserPolicyTests
{
    [Fact]
    public void LaunchOptions_SandboxOn_EmptyEnvironment_OnlyTheResolverRules()
    {
        var options = RenewerBrowserPolicy.LaunchOptions("/tmp");

        Assert.True(options.Headless);
        Assert.True(options.ChromiumSandbox);
        Assert.Equal(["HOME", "TMPDIR"], options.Env!.Select(p => p.Key).Order(StringComparer.Ordinal));
        Assert.All(options.Env!, p => Assert.Equal("/tmp", p.Value));
        Assert.Equal(["--host-resolver-rules=" + RenewerBrowserPolicy.HostResolverRules, "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"], options.Args!);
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

    [Fact]
    public void ResolverRules_MapEveryHostToNothing_ExceptExactlyTheHostList()
    {
        var rules = RenewerBrowserPolicy.HostResolverRules.Split(" , ");

        Assert.Equal("MAP * ~NOTFOUND", rules[0]);
        Assert.All(rules.Skip(1), rule => Assert.StartsWith("EXCLUDE ", rule, StringComparison.Ordinal));
        var excluded = rules.Skip(1).Select(rule => rule["EXCLUDE ".Length..]).ToList();
        Assert.Equal(
            [.. RenewerBrowserPolicy.AllowedHosts, "*." + RenewerBrowserPolicy.AllowedSubdomainParent],
            excluded);
        Assert.DoesNotContain(rules, rule => rule.Contains(',', StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("7tv.app")]
    [InlineData("api.7tv.app")]
    [InlineData("id.twitch.tv")]
    [InlineData("www.twitch.tv")]
    [InlineData("auth.twitch.tv")]
    [InlineData("assets.twitch.tv")]
    [InlineData("gql.twitch.tv")]
    [InlineData("evil7tv.app")]
    [InlineData("example.com")]
    public void ResolverRules_AndRouteList_AgreeOnEveryHost(string host)
    {
        var excluded = RenewerBrowserPolicy.HostResolverRules.Split(" , ").Skip(1).Select(rule => rule["EXCLUDE ".Length..]);
        var resolvable = excluded.Any(pattern => pattern.StartsWith("*.", StringComparison.Ordinal)
            ? host.EndsWith(pattern[1..], StringComparison.Ordinal)
            : host == pattern);

        Assert.Equal(RenewerBrowserPolicy.IsAllowed($"https://{host}/", "document"), resolvable);
    }

    [Theory]
    [InlineData("https://id.twitch.tv/oauth2/authorize", "net::ERR_NAME_NOT_RESOLVED", true)]
    [InlineData("https://7tv.app/login/callback", "net::ERR_CONNECTION_RESET", true)]
    [InlineData("https://elsewhere.example/landing", "net::ERR_NAME_NOT_RESOLVED", false)]
    [InlineData("https://id.twitch.tv/oauth2/authorize", "net::ERR_ABORTED", false)]
    public void NetworkFailure_CountsOnlyOnAnAllowedHost(string address, string error, bool expected)
    {
        Assert.Equal(expected, RenewerBrowserPolicy.IsNetworkFailureOnAllowedHost(address, "document", error));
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

    [Theory]
    [InlineData("script", "net::ERR_INSUFFICIENT_RESOURCES", true, false, true)]
    [InlineData("document", "net::ERR_INSUFFICIENT_RESOURCES", true, false, true)]
    [InlineData("fetch", "net::ERR_INSUFFICIENT_RESOURCES", true, false, true)]
    [InlineData("script", "net::ERR_INSUFFICIENT_RESOURCES", false, false, false)]
    [InlineData("fetch", "net::ERR_INSUFFICIENT_RESOURCES", false, false, false)]
    [InlineData("document", "net::ERR_INSUFFICIENT_RESOURCES", false, true, true)]
    [InlineData("image", "net::ERR_INSUFFICIENT_RESOURCES", true, false, false)]
    [InlineData("script", "net::ERR_NAME_NOT_RESOLVED", true, true, false)]
    [InlineData("script", "net::ERR_FAILED", true, true, false)]
    [InlineData("script", "net::ERR_ABORTED", true, true, false)]
    [InlineData("script", null, true, true, false)]
    public void IsOutOfSharedMemory_NeedsTheErrorAndTheCallbackOrANavigation(string resourceType, string? error, bool callbackSeen, bool mainFrameNavigation, bool expected)
    {
        Assert.Equal(expected, RenewerBrowserPolicy.IsOutOfSharedMemory(resourceType, error, callbackSeen, mainFrameNavigation));
    }
}
