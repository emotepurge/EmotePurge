using EmotePurge.Core.Services;
using Microsoft.Extensions.Time.Testing;
using Xunit;
using static EmotePurge.BotAccountRenewer.Tests.SessionCookieFixtures;

namespace EmotePurge.BotAccountRenewer.Tests;

// The helper `capture-session` (AK121), without a browser: the attach is a fake returning fixed cookies() lists. It writes
// only the required cookie with all attributes, mode 600, never a JWT, and nothing at all when a check fails.
public sealed class CaptureSessionCommandTests : IDisposable
{
    private readonly string _directory = Directory.CreateTempSubdirectory("renewer-capture-").FullName;
    private readonly StringWriter _output = new();

    private string OutputPath => Path.Combine(_directory, "session.json");

    public void Dispose()
    {
        _output.Dispose();
        Directory.Delete(_directory, recursive: true);
    }

    [Fact]
    public async Task ValidSession_WritesOnlyTheRequiredCookie_Private_AndWithoutJwt()
    {
        var jwt = Jwt("bot", Now, TimeSpan.FromDays(30));
        var browser = new CapturedBrowserState(true, [Persistent(), Other("auth-token"), Other("api_token", value: jwt), Other("seven", ".7tv.app", jwt)]);
        var attachedPort = 0;

        var exit = await CaptureSessionCommand.RunAsync(
            ["--out", OutputPath, "--port", "9333"], _output, (port, _) => { attachedPort = port; return Task.FromResult(browser); }, new FakeTimeProvider(new DateTimeOffset(Now)));

        Assert.Equal(0, exit);
        Assert.Equal(9333, attachedPort);
        var text = await File.ReadAllTextAsync(OutputPath);
        Assert.DoesNotContain("eyJ", text, StringComparison.Ordinal);
        Assert.DoesNotContain(jwt, _output.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(PersistentValue, _output.ToString(), StringComparison.Ordinal);
        var parsed = TwitchSessionCookieSet.Parse(await File.ReadAllBytesAsync(OutputPath), Now);
        Assert.Equal(TwitchSessionFileState.Valid, parsed.State);
        Assert.Equal(PersistentExpiry, parsed.File!.SessionExpiresAtUtc);
        var cookie = Assert.Single(parsed.File.Cookies);
        Assert.Equal(("persistent", ".twitch.tv", "/", true, true, "Lax"), (cookie.Name, cookie.Domain, cookie.Path, cookie.HttpOnly, cookie.Secure, cookie.SameSite));
        if (!OperatingSystem.IsWindows())
        {
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(OutputPath));
        }
    }

    [Fact]
    public async Task DefaultPort_Is9222()
    {
        var attachedPort = 0;

        await CaptureSessionCommand.RunAsync(
            ["--out", OutputPath], _output, (port, _) => { attachedPort = port; return Task.FromResult(new CapturedBrowserState(false, [])); }, TimeProvider.System);

        Assert.Equal(CaptureSessionCommand.DefaultPort, attachedPort);
    }

    public static TheoryData<string, CapturedBrowserState> FailingSessions => new()
    {
        { "7TV not logged in", new CapturedBrowserState(false, [Persistent()]) },
        { "foreign domain", new CapturedBrowserState(true, [Persistent(domain: ".evil.example")]) },
        { "required missing", new CapturedBrowserState(true, [Other("auth-token")]) },
        { "required twice", new CapturedBrowserState(true, [Persistent(), Persistent(domain: "www.twitch.tv")]) },
        { "required expired", new CapturedBrowserState(true, [Persistent(expires: Now.AddDays(-1))]) },
        { "too large", new CapturedBrowserState(true, [Persistent(value: new string('x', TwitchSessionCookieSet.MaxFileBytes))]) },
    };

    [Theory]
    [MemberData(nameof(FailingSessions))]
    public async Task FailingCheck_WritesNothing(string because, CapturedBrowserState browser)
    {
        var exit = await CaptureSessionCommand.WriteAsync(browser, OutputPath, _output, Now);

        Assert.True(exit == 1, because);
        Assert.False(File.Exists(OutputPath));
        Assert.Empty(Directory.EnumerateFiles(_directory));
        Assert.Contains("nothing written", _output.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task AttachFailure_WritesNothing_AndNamesTheLoopbackPort()
    {
        var exit = await CaptureSessionCommand.RunAsync(
            ["--out", OutputPath], _output, (_, _) => throw new InvalidOperationException("no browser"), TimeProvider.System);

        Assert.Equal(1, exit);
        Assert.False(File.Exists(OutputPath));
        Assert.Contains("127.0.0.1:9222", _output.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData]
    [InlineData("--out")]
    [InlineData("--port", "9222")]
    [InlineData("--out", "a", "--port", "80")]
    [InlineData("--out", "a", "--port", "x")]
    [InlineData("--out", "a", "--host", "10.0.0.1")]
    [InlineData("--out", "a", "--out", "b")]
    public async Task BadArguments_ShowUsage_AndAttachNothing(params string[] arguments)
    {
        var attached = false;

        var exit = await CaptureSessionCommand.RunAsync(
            arguments, _output, (_, _) => { attached = true; return Task.FromResult(new CapturedBrowserState(true, [])); }, TimeProvider.System);

        Assert.Equal(2, exit);
        Assert.False(attached);
        Assert.Contains("usage", _output.ToString(), StringComparison.Ordinal);
    }
}
