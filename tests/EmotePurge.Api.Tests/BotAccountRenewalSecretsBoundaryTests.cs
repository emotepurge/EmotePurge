using System.Net;
using System.Security.Cryptography;
using System.Text;
using EmotePurge.Core.Entities;
using EmotePurge.Core.Services;
using EmotePurge.Core.Twitch;
using EmotePurge.Infrastructure.BotAccount;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using NSubstitute;
using Xunit;

namespace EmotePurge.Api.Tests;

/// <summary>
/// The renewal's half of the trust boundary over HTTP (plan #487 T19, spec AK74/AK75): every answer of the machine route
/// (valid and broken JWT, wrong and right secret, binding errors, wrong content type) and of <c>PUT|DELETE
/// renewer-secret</c>, <c>POST renew</c> and <c>GET /</c>, and every line the Api's loggers write at trace level in every
/// category, is searched for the JWT and its segments, both secrets, a cookie value, <c>auth-token=</c>,
/// <c>persistent=</c> with its value and an address with <c>code=</c>. The service is substituted; what happens below it,
/// with persisted log capture, is <c>BotAccountTokenBoundaryTests</c> in Infrastructure.Tests.
/// </summary>
public class BotAccountRenewalSecretsBoundaryTests : IClassFixture<ApiFactory>
{
    private const string Admin = "900001";
    private const string TickPath = "/api/internal/bot-account/renewal/tick";
    private const string Jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIwMUJPVCIsImV4cCI6NDEwMjQ0NDgwMH0.cmVuZXdhbC1ib3VuZGFyeS1zaWduYXR1cmU";
    private const string CookieValue = "cookie-value-0123456789abcdef0123456789abcdef";
    private const string Junk = $"auth-token={CookieValue} persistent={CookieValue} https://id.twitch.tv/oauth2/authorize?code=oauth-code-123456&state=x";

    private static readonly string ResultPath = $"/api/internal/bot-account/renewal/runs/{Guid.NewGuid()}";

    private readonly ApiFactory _factory;
    private readonly string _secret = NewSecret();
    private readonly string _wrong = NewSecret();

    public BotAccountRenewalSecretsBoundaryTests(ApiFactory factory)
    {
        _factory = factory;
        _factory.BotAccountRenewal.ClearReceivedCalls();
        _factory.BotAccountRenewal.TickAsync(Arg.Any<byte[]>(), Arg.Any<BotAccountTick>(), Arg.Any<CancellationToken>()).Returns(BotAccountTickResult.NothingToDo);
        _factory.BotAccountRenewal.ReportRunAsync(Arg.Any<byte[]>(), Arg.Any<Guid>(), Arg.Any<BotAccountRunReport>(), Arg.Any<CancellationToken>())
            .Returns(BotAccountRunReportOutcome.Acknowledged);
        _factory.BotAccountRenewal.SetRenewerSecretAsync(Arg.Any<string?>(), Arg.Any<AuditActor>(), Arg.Any<CancellationToken>())
            .Returns(BotAccountRenewerSecretSetOutcome.Set);
        _factory.BotAccountRenewal.RequestRenewalAsync(Arg.Any<AuditActor>(), Arg.Any<CancellationToken>()).Returns(true);
        _factory.BotAccount.ClearReceivedCalls();
        _factory.BotAccount.GetAsync(Arg.Any<CancellationToken>())
            .Returns(new BotAccountStateDto(true, BotAccountStatus.Valid, null, null, "01BOT", null, null, false, null, BotAccountRenewalStateDto.Empty(true), []));
        _factory.ChannelAccess.IsGlobalAdmin(Arg.Any<TwitchPrincipalInfo>())
            .Returns(call => call.Arg<TwitchPrincipalInfo>().TwitchUserId == Admin);
    }

    public static TheoryData<string, string> MachineBodies => new()
    {
        { "valid result", $$"""{"token":"{{Jwt}}","sessionState":"valid","sessionExpiresAtUtc":"2027-05-19T20:36:09Z","note":"{{Junk}}"}""" },
        { "broken json", $$"""{"token":"{{Jwt}}","sessionState":"valid","note":"{{Junk}}""" },
        { "wrong field type", $$"""{"token":12345,"sessionState":"valid","note":"{{Junk}}"}""" },
        { "token and code", $$"""{"token":"{{Jwt}}","errorCode":"unavailable","sessionState":"valid","note":"{{Junk}}"}""" },
        { "unknown code", $$"""{"errorCode":"{{Junk}}","sessionState":"valid"}""" },
        { "unknown state", $$"""{"token":"{{Jwt}}","sessionState":"{{Junk}}"}""" },
        { "oversized", $$"""{"token":"{{Jwt}}.{{new string('A', 17 * 1024)}}","sessionState":"valid"}""" },
        { "array", $$"""["{{Jwt}}","{{Junk}}"]""" },
        { "empty", string.Empty },
    };

    [Theory]
    [MemberData(nameof(MachineBodies))]
    public async Task MachineRoute_EveryBodyEveryCredential_LeaksNothingIntoTheAnswerOrAnyLog(string name, string body)
    {
        Assert.NotEmpty(name);
        using var logs = new TraceCapture();
        using var factory = Host(logs);

        foreach (var bearer in new string?[] { _secret, _wrong, null })
        {
            foreach (var path in new[] { TickPath, ResultPath })
            {
                AssertClean(await SendAsync(factory, "POST", path, body, bearer), Watch());
            }
        }

        AssertClean(logs, Watch());
    }

    [Theory]
    [InlineData("application/json", "{\"token\":\"@T@\"")]
    [InlineData("text/plain", "@T@")]
    [InlineData("application/x-www-form-urlencoded", "token=@T@&n=@J@")]
    public async Task MachineRoute_WrongContentTypeOrFraming_LeaksNothing(string contentType, string template)
    {
        using var logs = new TraceCapture();
        using var factory = Host(logs);
        var body = template.Replace("@T@", Jwt, StringComparison.Ordinal).Replace("@J@", Junk, StringComparison.Ordinal);

        foreach (var bearer in new string?[] { _secret, _wrong })
        {
            var answer = await SendAsync(factory, "POST", ResultPath, body, bearer, contentType: contentType);
            Assert.True((int)answer.StatusCode is >= 400 and < 500, $"Unexpected status {(int)answer.StatusCode}.");
            AssertClean(answer, Watch());
        }

        AssertClean(logs, Watch());
    }

    // A service that throws mid-request: the middleware answers with the generic code and logs the exception, never the
    // body, the JWT or the secret the request carried.
    [Fact]
    public async Task MachineRoute_AnExceptionBehindTheFilter_LeaksNothing()
    {
        using var logs = new TraceCapture();
        using var factory = Host(logs);
        _factory.BotAccountRenewal.ReportRunAsync(Arg.Any<byte[]>(), Arg.Any<Guid>(), Arg.Any<BotAccountRunReport>(), Arg.Any<CancellationToken>())
            .Returns<Task<BotAccountRunReportOutcome>>(_ => throw new InvalidOperationException("forced failure behind the filter", new TimeoutException("inner")));
        _factory.BotAccountRenewal.TickAsync(Arg.Any<byte[]>(), Arg.Any<BotAccountTick>(), Arg.Any<CancellationToken>())
            .Returns<Task<BotAccountTickResult>>(_ => throw new InvalidOperationException("forced tick failure"));
        var result = $$"""{"token":"{{Jwt}}","sessionState":"valid","sessionExpiresAtUtc":"2027-05-19T20:36:09Z"}""";

        var report = await SendAsync(factory, "POST", ResultPath, result, _secret);
        var tick = await SendAsync(factory, "POST", TickPath, """{"sessionState":"valid"}""", _secret);

        Assert.Equal((HttpStatusCode.InternalServerError, HttpStatusCode.InternalServerError), (report.StatusCode, tick.StatusCode));
        AssertClean(report, Watch());
        AssertClean(tick, Watch());
        AssertClean(logs, Watch());
        Assert.Contains(logs.Lines, line => line.Exception is not null && line.Exception.Contains("forced failure behind the filter", StringComparison.Ordinal));
    }

    [Fact]
    public async Task RenewerSecretRoutes_RenewAndRead_LeakNothing_AlsoWhenRefusedOrFailing()
    {
        using var logs = new TraceCapture();
        using var factory = Host(logs);
        var setBody = $$"""{"secret":"{{_secret}}","note":"{{Junk}}"}""";

        foreach (var outcome in new[] { BotAccountRenewerSecretSetOutcome.Set, BotAccountRenewerSecretSetOutcome.Malformed, BotAccountRenewerSecretSetOutcome.Disabled, (BotAccountRenewerSecretSetOutcome)99 })
        {
            _factory.BotAccountRenewal.SetRenewerSecretAsync(Arg.Any<string?>(), Arg.Any<AuditActor>(), Arg.Any<CancellationToken>()).Returns(outcome);
            AssertClean(await SendAsync(factory, "PUT", "/api/admin/bot-account/renewer-secret", setBody), Watch());
        }

        foreach (var body in new[] { """{"secret":12345}""", $$"""{"secret":"{{_secret}}""", "null", string.Empty, $$"""["{{_secret}}"]""" })
        {
            AssertClean(await SendAsync(factory, "PUT", "/api/admin/bot-account/renewer-secret", body), Watch());
        }

        AssertClean(await SendAsync(factory, "DELETE", "/api/admin/bot-account/renewer-secret"), Watch());
        AssertClean(await SendAsync(factory, "POST", "/api/admin/bot-account/renew", setBody), Watch());
        AssertClean(await SendAsync(factory, "GET", "/api/admin/bot-account"), Watch());

        _factory.BotAccountRenewal.SetRenewerSecretAsync(Arg.Any<string?>(), Arg.Any<AuditActor>(), Arg.Any<CancellationToken>())
            .Returns<Task<BotAccountRenewerSecretSetOutcome>>(_ => throw new InvalidOperationException("secret store failed"));
        _factory.BotAccount.GetAsync(Arg.Any<CancellationToken>()).Returns<Task<BotAccountStateDto>>(_ => throw new InvalidOperationException("read failed"));
        var failedSet = await SendAsync(factory, "PUT", "/api/admin/bot-account/renewer-secret", setBody);
        var failedRead = await SendAsync(factory, "GET", "/api/admin/bot-account");

        Assert.Equal((HttpStatusCode.InternalServerError, HttpStatusCode.InternalServerError), (failedSet.StatusCode, failedRead.StatusCode));
        AssertClean(failedSet, Watch());
        AssertClean(failedRead, Watch());
        AssertClean(logs, Watch());
    }

    [Theory]
    [InlineData(null, HttpStatusCode.Unauthorized)]
    [InlineData("100500", HttpStatusCode.Forbidden)]
    public async Task AdminRenewalRoutes_WithoutASessionOrAdminRight_LeakNothing(string? userId, HttpStatusCode expected)
    {
        using var logs = new TraceCapture();
        using var factory = Host(logs);
        var body = $$"""{"secret":"{{_secret}}"}""";

        foreach (var (method, path) in new[]
        {
            ("PUT", "/api/admin/bot-account/renewer-secret"), ("DELETE", "/api/admin/bot-account/renewer-secret"),
            ("POST", "/api/admin/bot-account/renew"), ("GET", "/api/admin/bot-account"),
        })
        {
            var answer = await SendAsync(factory, method, path, method == "PUT" ? body : null, userId: userId);
            Assert.Equal(expected, answer.StatusCode);
            AssertClean(answer, Watch());
        }

        AssertClean(logs, Watch());
        await _factory.BotAccountRenewal.DidNotReceive().SetRenewerSecretAsync(Arg.Any<string?>(), Arg.Any<AuditActor>(), Arg.Any<CancellationToken>());
        await _factory.BotAccountRenewal.DidNotReceive().DeleteRenewerSecretAsync(Arg.Any<AuditActor>(), Arg.Any<CancellationToken>());
        await _factory.BotAccountRenewal.DidNotReceive().RequestRenewalAsync(Arg.Any<AuditActor>(), Arg.Any<CancellationToken>());
    }

    private string[] Watch()
    {
        var parts = Jwt.Split('.');
        return [Jwt, parts[1], parts[2], _secret, _wrong, CookieValue, "auth-token=", "persistent=", "code=oauth-code-123456", "Bearer " + _secret, "Bearer " + _wrong, new string('A', 200)];
    }

    private static void AssertClean(Answer answer, string[] watch)
    {
        foreach (var value in watch)
        {
            Assert.False(
                answer.Everything.Contains(value, StringComparison.OrdinalIgnoreCase),
                $"The answer ({(int)answer.StatusCode}) contains a forbidden value of {value.Length} characters.");
        }
    }

    private static void AssertClean(TraceCapture logs, string[] watch)
    {
        Assert.NotEmpty(logs.Lines);
        Assert.Contains(logs.Lines, line => line.Level < LogLevel.Information);
        foreach (var line in logs.Lines)
        {
            foreach (var value in watch)
            {
                Assert.False(
                    line.AllText.Contains(value, StringComparison.OrdinalIgnoreCase),
                    $"A {line.Level} line of {line.Category} contains a forbidden value of {value.Length} characters.");
            }
        }
    }

    private WebApplicationFactory<Program> Host(TraceCapture logs)
    {
        var factory = _factory.WithBotAccountRenewalEnabled(builder => builder.ConfigureLogging(logging =>
        {
            logging.SetMinimumLevel(LogLevel.Trace);
            logging.AddFilter<TraceCapture>(null, LogLevel.Trace);
            logging.AddProvider(logs);
        }));
        factory.Services.GetRequiredService<BotAccountRenewerSecretHolder>().Set(BotAccountRenewerSecret.HashHex(_secret));
        return factory;
    }

    private static string NewSecret() =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static async Task<Answer> SendAsync(
        WebApplicationFactory<Program> factory, string method, string path, string? body = null, string? bearer = null, string? userId = Admin, string contentType = "application/json")
    {
        // Machine-route callers have no session; the admin routes default to the admin's.
        if (path.StartsWith("/api/internal", StringComparison.Ordinal))
        {
            userId = null;
        }

        var client = factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
        var request = new HttpRequestMessage(new HttpMethod(method), path);
        if (userId is not null)
        {
            request.Headers.Add(TestAuthHandler.UserIdHeader, userId);
            request.Headers.Add(TestAuthHandler.LoginHeader, "someadmin");
        }

        if (bearer is not null)
        {
            request.Headers.TryAddWithoutValidation("Authorization", $"Bearer {bearer}");
        }

        if (body is not null)
        {
            request.Content = new StringContent(body, Encoding.UTF8);
            request.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(contentType);
        }

        using var response = await client.SendAsync(request);
        var text = await response.Content.ReadAsStringAsync();
        var headers = string.Join('\n', response.Headers.Concat(response.Content.Headers).Select(h => $"{h.Key}: {string.Join(',', h.Value)}"));
        return new Answer(response.StatusCode, $"{(int)response.StatusCode} {response.ReasonPhrase}\n{headers}\n{text}");
    }

    private sealed record Answer(HttpStatusCode StatusCode, string Everything);
}
