using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using EmotePurge.Api.Validation;
using EmotePurge.Core.Entities;
using EmotePurge.Core.Services;
using EmotePurge.Core.Twitch;
using EmotePurge.Infrastructure.BotAccount;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using NSubstitute;
using Xunit;

namespace EmotePurge.Api.Tests;

/// <summary>
/// The renewal's API half over the real pipeline (#487, plan 2.13, T16): the machine route's filter, switches, rate limit
/// with its two buckets (Revision 5 S5-1), body handling after the filter and the absence of CORS (AK109); the admin
/// routes <c>renew</c> and <c>renewer-secret</c> in the filter matrix under the switch states; the alarm endpoint and the
/// <c>/api/health</c> counter-check (AK114). The service is substituted (its effects are pinned in
/// <c>BotAccountRenewalServiceTests</c>); the secret holder and the partitioner are the real ones.
/// </summary>
public class BotAccountRenewalEndpointsTests : IClassFixture<ApiFactory>
{
    private const string Admin = "900001";
    private const string TickPath = "/api/internal/bot-account/renewal/tick";
    private const string TickBody = """{"sessionState":"valid","sessionExpiresAtUtc":"2027-05-19T20:36:09Z","renewerVersion":"1.0.0"}""";
    private const string Jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIwMUJPVCIsImV4cCI6NDEwMjQ0NDgwMH0.c2lnbmF0dXJl";

    private static readonly Guid RunId = Guid.Parse("0f8fad5b-d9cb-469f-a165-70867728950e");
    private static readonly string ResultPath = $"/api/internal/bot-account/renewal/runs/{RunId}";
    private static readonly string ResultBody = $$"""{"token":"{{Jwt}}","sessionState":"valid","sessionExpiresAtUtc":"2027-05-19T20:36:09Z"}""";

    private readonly ApiFactory _factory;
    private readonly string _secret = NewSecret();

    public BotAccountRenewalEndpointsTests(ApiFactory factory)
    {
        _factory = factory;
        _factory.BotAccountRenewal.ClearReceivedCalls();
        _factory.BotAccount.ClearReceivedCalls();
        _factory.BotAccountRenewal.TickAsync(Arg.Any<byte[]>(), Arg.Any<BotAccountTick>(), Arg.Any<CancellationToken>())
            .Returns(BotAccountTickResult.NothingToDo);
        _factory.BotAccountRenewal.ReportRunAsync(Arg.Any<byte[]>(), Arg.Any<Guid>(), Arg.Any<BotAccountRunReport>(), Arg.Any<CancellationToken>())
            .Returns(BotAccountRunReportOutcome.Acknowledged);
        _factory.ChannelAccess.IsGlobalAdmin(Arg.Any<TwitchPrincipalInfo>())
            .Returns(call => call.Arg<TwitchPrincipalInfo>().TwitchUserId == Admin);
    }

    public static TheoryData<string, string> MachineRoutes => new()
    {
        { TickPath, TickBody },
        { ResultPath, ResultBody },
    };

    // ------------------------------------------------------------------------------------ AK109: authentication

    public static TheoryData<string, string, string> UnauthenticatedCases => new()
    {
        { TickPath, TickBody, "none" }, { TickPath, TickBody, "wrong" }, { TickPath, TickBody, "revoked" }, { TickPath, TickBody, "sessionOnly" },
        { TickPath, TickBody, "basic" },
        { ResultPath, ResultBody, "none" }, { ResultPath, ResultBody, "wrong" }, { ResultPath, ResultBody, "revoked" }, { ResultPath, ResultBody, "sessionOnly" },
    };

    // Without, with a wrong or with a revoked secret: 401 without a body. A valid session cookie without the header is
    // 401 as well: the route knows no session.
    [Theory]
    [MemberData(nameof(UnauthenticatedCases))]
    public async Task MachineRoute_WithoutTheCurrentSecret_Answers401WithoutABody(string path, string body, string credentials)
    {
        using var factory = RenewalHost();
        if (credentials == "revoked")
        {
            Holder(factory).Set(null);
        }

        var bearer = credentials switch
        {
            "wrong" => NewSecret(),
            "revoked" => _secret,
            _ => null,
        };
        var response = await SendAsync(
            factory, "POST", path, body, bearer: bearer, userId: credentials == "sessionOnly" ? Admin : null,
            authorization: credentials == "basic" ? "Basic " + _secret : null);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Empty(await response.Content.ReadAsStringAsync());
        Assert.Empty(_factory.BotAccountRenewal.ReceivedCalls());
    }

    // PR-1 review (body binding before the filter): the body is read only behind the filter, so a malformed body from a
    // caller without the secret is the same 401, never a 400 that would answer before authentication.
    [Theory]
    [InlineData("{not json")]
    [InlineData("")]
    public async Task MachineRoute_AMalformedBodyWithoutTheSecret_Is401_Not400(string body)
    {
        using var factory = RenewalHost();

        var tick = await SendAsync(factory, "POST", TickPath, body);
        var result = await SendAsync(factory, "POST", ResultPath, body);

        Assert.Equal((HttpStatusCode.Unauthorized, HttpStatusCode.Unauthorized), (tick.StatusCode, result.StatusCode));
    }

    public static TheoryData<string, string, string> SwitchesOff => new()
    {
        { TickPath, TickBody, "Wishes:Enabled" }, { TickPath, TickBody, "BotAccount:Enabled" }, { TickPath, TickBody, "BotAccount:Renewal:Enabled" },
        { ResultPath, ResultBody, "Wishes:Enabled" }, { ResultPath, ResultBody, "BotAccount:Enabled" }, { ResultPath, ResultBody, "BotAccount:Renewal:Enabled" },
    };

    // One of the three switches off: 404 without a body, even with the right secret.
    [Theory]
    [MemberData(nameof(SwitchesOff))]
    public async Task MachineRoute_WithOneSwitchOff_Answers404WithoutABody(string path, string body, string setting)
    {
        using var factory = RenewalHost(builder => builder.UseSetting(setting, "false"));

        var response = await SendAsync(factory, "POST", path, body, bearer: _secret);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Empty(await response.Content.ReadAsStringAsync());
        Assert.Empty(_factory.BotAccountRenewal.ReceivedCalls());
    }

    // ------------------------------------------------------------------------------------ answers

    [Fact]
    public async Task Tick_PassesTheHashAndTheBody_AndMapsEveryKind()
    {
        using var factory = RenewalHost();

        var nothing = await SendAsync(factory, "POST", TickPath, TickBody, bearer: _secret);
        Assert.Equal(HttpStatusCode.NoContent, nothing.StatusCode);
        await _factory.BotAccountRenewal.Received(1).TickAsync(
            Arg.Is<byte[]>(h => h.SequenceEqual(SHA256.HashData(Encoding.UTF8.GetBytes(_secret)))),
            new BotAccountTick(TwitchSessionStates.Valid, new DateTime(2027, 5, 19, 20, 36, 9, DateTimeKind.Utc)),
            Arg.Any<CancellationToken>());

        var runId = Guid.NewGuid();
        _factory.BotAccountRenewal.TickAsync(Arg.Any<byte[]>(), Arg.Any<BotAccountTick>(), Arg.Any<CancellationToken>())
            .Returns(new BotAccountTickResult(BotAccountTickKind.Run, runId, "01BOT"));
        var run = await SendAsync(factory, "POST", TickPath, TickBody, bearer: _secret);
        Assert.Equal(HttpStatusCode.OK, run.StatusCode);
        var root = JsonDocument.Parse(await run.Content.ReadAsStringAsync()).RootElement;
        Assert.Equal(["botSevenTvUserId", "runId"], root.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.Equal((runId, "01BOT"), (root.GetProperty("runId").GetGuid(), root.GetProperty("botSevenTvUserId").GetString()));

        // The check under the row lock overrules the filter (S5-4).
        _factory.BotAccountRenewal.TickAsync(Arg.Any<byte[]>(), Arg.Any<BotAccountTick>(), Arg.Any<CancellationToken>())
            .Returns(BotAccountTickResult.Unauthorized);
        var late = await SendAsync(factory, "POST", TickPath, TickBody, bearer: _secret);
        Assert.Equal(HttpStatusCode.Unauthorized, late.StatusCode);
        Assert.Empty(await late.Content.ReadAsStringAsync());
    }

    [Theory]
    [InlineData(BotAccountRunReportOutcome.Acknowledged, HttpStatusCode.NoContent)]
    [InlineData(BotAccountRunReportOutcome.Stale, HttpStatusCode.Conflict)]
    [InlineData(BotAccountRunReportOutcome.Unauthorized, HttpStatusCode.Unauthorized)]
    public async Task Result_MapsEveryOutcome_WithoutABody(BotAccountRunReportOutcome outcome, HttpStatusCode expected)
    {
        _factory.BotAccountRenewal.ReportRunAsync(Arg.Any<byte[]>(), Arg.Any<Guid>(), Arg.Any<BotAccountRunReport>(), Arg.Any<CancellationToken>())
            .Returns(outcome);
        using var factory = RenewalHost();

        var response = await SendAsync(factory, "POST", ResultPath, ResultBody, bearer: _secret);

        Assert.Equal(expected, response.StatusCode);
        var text = await response.Content.ReadAsStringAsync();
        Assert.Empty(text);
        await _factory.BotAccountRenewal.Received(1).ReportRunAsync(
            Arg.Any<byte[]>(),
            RunId,
            Arg.Is<BotAccountRunReport>(r => r.Token == Jwt && r.ErrorCode == null && r.SessionState == TwitchSessionStates.Valid),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Result_WithAnErrorCodeAndTheSessionLost_PassesBothApart()
    {
        using var factory = RenewalHost();

        var response = await SendAsync(factory, "POST", ResultPath, """{"errorCode":"consent_required","sessionState":"lost"}""", bearer: _secret);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        await _factory.BotAccountRenewal.Received(1).ReportRunAsync(
            Arg.Any<byte[]>(),
            RunId,
            Arg.Is<BotAccountRunReport>(r => r.Token == null && r.ErrorCode == BotAccountRenewalCodes.ConsentRequired
                && r.SessionState == TwitchSessionStates.Lost && r.SessionExpiresAtUtc == null),
            Arg.Any<CancellationToken>());
    }

    public static TheoryData<string, string> MalformedBodies => new()
    {
        { TickPath, "{not json" },
        { TickPath, "{}" },
        { TickPath, """{"sessionState":"broken"}""" },
        { TickPath, $$"""{"sessionState":"valid","renewerVersion":"{{new string('v', 65)}}"}""" },
        { ResultPath, "{not json" },
        { ResultPath, """{"sessionState":"valid"}""" },
        { ResultPath, $$"""{"token":"{{Jwt}}","errorCode":"unavailable","sessionState":"valid"}""" },
        { ResultPath, """{"errorCode":"key_mismatch","sessionState":"valid"}""" },
        { ResultPath, """{"errorCode":"swap_rejected","sessionState":"valid"}""" },
        { ResultPath, """{"errorCode":"made_up","sessionState":"valid"}""" },
        { ResultPath, $$"""{"token":"{{Jwt}}"}""" },
        { ResultPath, $$"""{"token":"","sessionState":"valid"}""" },
        { ResultPath, $$"""{"token":"{{new string('a', 9000)}}","sessionState":"valid"}""" },
        { ResultPath, $$"""{"token":"{{new string('a', 20_000)}}","sessionState":"valid"}""" },
    };

    // Behind the filter a malformed body is 400 invalid_request_body and reaches no service.
    [Theory]
    [MemberData(nameof(MalformedBodies))]
    public async Task MachineRoute_AMalformedBodyWithTheSecret_Is400_AndWritesNothing(string path, string body)
    {
        using var factory = RenewalHost();

        var response = await SendAsync(factory, "POST", path, body, bearer: _secret);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(ApiErrorCodes.InvalidRequestBody, await ReadErrorCodeAsync(response));
        Assert.Empty(_factory.BotAccountRenewal.ReceivedCalls());
    }

    [Fact]
    public async Task MachineRoute_ANonJsonBody_Is400()
    {
        using var factory = RenewalHost();
        var client = factory.CreateClient();
        var request = new HttpRequestMessage(HttpMethod.Post, TickPath)
        {
            Content = new StringContent("sessionState=valid", Encoding.UTF8, "application/x-www-form-urlencoded"),
        };
        request.Headers.Add("Authorization", $"Bearer {_secret}");

        var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    // Plan T16: no body of the machine route can reach the kill switch, the identity version, the runner epoch or the bot
    // id. Fields like that are not part of what the route hands the service, whatever a body carries.
    [Fact]
    public async Task MachineRoute_ForeignFieldsInABody_NeverReachTheService()
    {
        using var factory = RenewalHost();
        const string Extra = ""","killSwitch":true,"identityVersion":99,"runnerEpoch":99,"botSevenTvUserId":"01EVIL","credentialVersion":99""";

        var tick = await SendAsync(factory, "POST", TickPath, "{\"sessionState\":\"valid\"" + Extra + "}", bearer: _secret);
        var result = await SendAsync(factory, "POST", ResultPath, "{\"errorCode\":\"unavailable\",\"sessionState\":\"valid\"" + Extra + "}", bearer: _secret);

        Assert.Equal((HttpStatusCode.NoContent, HttpStatusCode.NoContent), (tick.StatusCode, result.StatusCode));
        await _factory.BotAccountRenewal.Received(1).TickAsync(Arg.Any<byte[]>(), new BotAccountTick(TwitchSessionStates.Valid, null), Arg.Any<CancellationToken>());
        var forbidden = new[] { "KillSwitch", "IdentityVersion", "RunnerEpoch", "BotSevenTvUserId", "CredentialVersion", "KillSwitchVersion" };
        Assert.DoesNotContain(typeof(BotAccountTick).GetProperties(), p => forbidden.Contains(p.Name));
        Assert.DoesNotContain(typeof(BotAccountRunReport).GetProperties(), p => forbidden.Contains(p.Name));
        Assert.DoesNotContain(
            typeof(IBotAccountRenewalService).GetMethods().SelectMany(m => m.GetParameters()),
            p => forbidden.Contains(p.Name!, StringComparer.OrdinalIgnoreCase));
    }

    // ------------------------------------------------------------------------------------ AK109: rate limit (S5-1)

    [Fact]
    public async Task MachineRoute_TheRenewersBucketHasItsLimit()
    {
        using var factory = RenewalHost(builder => builder.UseSetting("RateLimiting:BotAccountRenewer:PermitLimit", "2"));

        var answers = new List<HttpStatusCode>();
        for (var i = 0; i < 3; i++)
        {
            answers.Add((await SendAsync(factory, "POST", TickPath, TickBody, bearer: _secret)).StatusCode);
        }

        Assert.Equal([HttpStatusCode.NoContent, HttpStatusCode.NoContent, HttpStatusCode.TooManyRequests], answers);
    }

    // Revision 5 S5-1: the unauthenticated bucket of one source IP, emptied with a wrong bearer value, leaves a valid tick
    // and a valid result untouched.
    [Fact]
    public async Task MachineRoute_AnExhaustedUnauthenticatedBucket_LeavesTheRenewerThrough()
    {
        using var factory = RenewalHost(builder => builder.UseSetting("RateLimiting:BotAccountRenewerUnauthenticated:PermitLimit", "2"));
        var wrong = NewSecret();

        var unauthenticated = new List<HttpStatusCode>();
        for (var i = 0; i < 4; i++)
        {
            unauthenticated.Add((await SendAsync(factory, "POST", TickPath, TickBody, bearer: wrong)).StatusCode);
        }

        var tick = await SendAsync(factory, "POST", TickPath, TickBody, bearer: _secret);
        var result = await SendAsync(factory, "POST", ResultPath, ResultBody, bearer: _secret);

        Assert.Equal(
            [HttpStatusCode.Unauthorized, HttpStatusCode.Unauthorized, HttpStatusCode.TooManyRequests, HttpStatusCode.TooManyRequests],
            unauthenticated);
        Assert.Equal((HttpStatusCode.NoContent, HttpStatusCode.NoContent), (tick.StatusCode, result.StatusCode));
    }

    // The holder the service updates after a rotation decides at once, for the bucket and for the filter.
    [Fact]
    public async Task MachineRoute_AfterARotationOfTheHolder_TheOldSecretIs401_TheNewOneWorks()
    {
        using var factory = RenewalHost();
        var rotated = NewSecret();

        Holder(factory).Set(BotAccountRenewerSecret.HashHex(rotated));
        var old = await SendAsync(factory, "POST", TickPath, TickBody, bearer: _secret);
        var current = await SendAsync(factory, "POST", TickPath, TickBody, bearer: rotated);

        Assert.Equal((HttpStatusCode.Unauthorized, HttpStatusCode.NoContent), (old.StatusCode, current.StatusCode));
    }

    // ------------------------------------------------------------------------------------ AK109: no CORS

    [Fact]
    public async Task MachineRoute_SendsNoCorsHeaders()
    {
        using var factory = RenewalHost();

        var post = await SendAsync(factory, "POST", TickPath, TickBody, bearer: _secret, origin: "https://evil.example");
        var client = factory.CreateClient();
        var preflight = new HttpRequestMessage(HttpMethod.Options, TickPath);
        preflight.Headers.Add("Origin", "https://evil.example");
        preflight.Headers.Add("Access-Control-Request-Method", "POST");
        preflight.Headers.Add("Access-Control-Request-Headers", "authorization");
        var options = await client.SendAsync(preflight);

        Assert.Equal(HttpStatusCode.NoContent, post.StatusCode);
        Assert.NotEqual(HttpStatusCode.NoContent, options.StatusCode);
        foreach (var response in new[] { post, options })
        {
            Assert.DoesNotContain(response.Headers, h => h.Key.StartsWith("Access-Control-", StringComparison.OrdinalIgnoreCase));
        }
    }

    // ------------------------------------------------------------------------------------ admin routes

    public static TheoryData<string, string, string?> AdminRoutes => new()
    {
        { "POST", "/api/admin/bot-account/renew", null },
        { "PUT", "/api/admin/bot-account/renewer-secret", $$"""{"secret":"{{NewSecret()}}"}""" },
        { "DELETE", "/api/admin/bot-account/renewer-secret", null },
    };

    [Theory]
    [MemberData(nameof(AdminRoutes))]
    public async Task AdminRoute_Answers401WithoutASession(string method, string path, string? body)
    {
        using var factory = RenewalHost();

        var response = await SendAsync(factory, method, path, body, userId: null);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Empty(_factory.BotAccountRenewal.ReceivedCalls());
    }

    // AK109: no admin → 403, under both switch states, before any switch decides.
    [Theory]
    [MemberData(nameof(AdminRoutes))]
    public async Task AdminRoute_Answers403ForANonAdmin_UnderBothSwitchStates(string method, string path, string? body)
    {
        using var on = RenewalHost();

        var off = await SendAsync(_factory, method, path, body, userId: "123");
        var enabled = await SendAsync(on, method, path, body, userId: "123");

        Assert.Equal((HttpStatusCode.Forbidden, HttpStatusCode.Forbidden), (off.StatusCode, enabled.StatusCode));
        Assert.Empty(_factory.BotAccountRenewal.ReceivedCalls());
    }

    public static TheoryData<string, string, string?, string?> SwitchOffAdminCases
    {
        get
        {
            var data = new TheoryData<string, string, string?, string?>();
            foreach (var setting in new string?[] { null, "Wishes:Enabled", "BotAccount:Enabled", "BotAccount:Renewal:Enabled" })
            {
                data.Add("POST", "/api/admin/bot-account/renew", null, setting);
                data.Add("PUT", "/api/admin/bot-account/renewer-secret", "", setting);
            }

            return data;
        }
    }

    // renew and PUT renewer-secret need all three switches: 404 bot_account_disabled after the filter, whatever the body.
    // (null: the base factory, renewal off.)
    [Theory]
    [MemberData(nameof(SwitchOffAdminCases))]
    public async Task AdminRoute_RenewAndSetSecret_Answer404Disabled_WithASwitchOff(string method, string path, string? body, string? setting)
    {
        using var factory = setting is null ? null : RenewalHost(builder => builder.UseSetting(setting, "false"));

        var response = await SendAsync((WebApplicationFactory<Program>?)factory ?? _factory, method, path, body);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal(ApiErrorCodes.BotAccountDisabled, await ReadErrorCodeAsync(response));
        Assert.Empty(_factory.BotAccountRenewal.ReceivedCalls());
    }

    // Revoking the secret is step 2 of the emergency stop: reachable with every switch off.
    [Fact]
    public async Task AdminRoute_DeleteSecret_IsReachable_WithTheSwitchesOff()
    {
        var response = await SendAsync(_factory, "DELETE", "/api/admin/bot-account/renewer-secret");

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        await _factory.BotAccountRenewal.Received(1).DeleteRenewerSecretAsync(Arg.Is<AuditActor>(a => a.TwitchUserId == Admin), Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task AdminRoute_Renew_Answers204_WithTheCallerAsActor()
    {
        _factory.BotAccountRenewal.RequestRenewalAsync(Arg.Any<AuditActor>(), Arg.Any<CancellationToken>()).Returns(true);
        using var factory = RenewalHost();

        var response = await SendAsync(factory, "POST", "/api/admin/bot-account/renew");

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        await _factory.BotAccountRenewal.Received(1).RequestRenewalAsync(Arg.Is<AuditActor>(a => a.TwitchUserId == Admin), Arg.Any<CancellationToken>());
    }

    // AK109: only the hash is stored (service), and no answer carries the secret.
    [Theory]
    [InlineData(BotAccountRenewerSecretSetOutcome.Set, HttpStatusCode.NoContent, null)]
    [InlineData(BotAccountRenewerSecretSetOutcome.Malformed, HttpStatusCode.BadRequest, ApiErrorCodes.BotAccountRenewerSecretMalformed)]
    [InlineData(BotAccountRenewerSecretSetOutcome.Disabled, HttpStatusCode.NotFound, ApiErrorCodes.BotAccountDisabled)]
    public async Task AdminRoute_SetSecret_MapsEveryOutcome_AndNeverEchoesTheSecret(
        BotAccountRenewerSecretSetOutcome outcome, HttpStatusCode expected, string? errorCode)
    {
        _factory.BotAccountRenewal.SetRenewerSecretAsync(Arg.Any<string?>(), Arg.Any<AuditActor>(), Arg.Any<CancellationToken>()).Returns(outcome);
        using var factory = RenewalHost();
        var secret = NewSecret();

        var response = await SendAsync(factory, "PUT", "/api/admin/bot-account/renewer-secret", $$"""{"secret":"{{secret}}"}""");

        Assert.Equal(expected, response.StatusCode);
        var text = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain(secret, text, StringComparison.Ordinal);
        if (errorCode is not null)
        {
            Assert.Equal(errorCode, JsonDocument.Parse(text).RootElement.GetProperty("errorCode").GetString());
        }

        await _factory.BotAccountRenewal.Received(1).SetRenewerSecretAsync(secret, Arg.Is<AuditActor>(a => a.TwitchUserId == Admin), Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task AdminRoute_SetSecret_WithoutABody_Is400InvalidRequestBody()
    {
        using var factory = RenewalHost();

        var response = await SendAsync(factory, "PUT", "/api/admin/bot-account/renewer-secret", "");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(ApiErrorCodes.InvalidRequestBody, await ReadErrorCodeAsync(response));
        Assert.Empty(_factory.BotAccountRenewal.ReceivedCalls());
    }

    // The read's renewal object: codes and instants only, no secret, no hash, no run id.
    [Fact]
    public async Task AdminRead_CarriesTheRenewalStateAndTheAlertReasons()
    {
        var at = new DateTime(2026, 11, 28, 12, 0, 0, DateTimeKind.Utc);
        _factory.BotAccount.GetAsync(Arg.Any<CancellationToken>()).Returns(new BotAccountStateDto(
            true, BotAccountStatus.Valid, at.AddDays(20), 20, "01BOT", at, null, false, null,
            new BotAccountRenewalStateDto(true, at, at, BotAccountRenewalCodes.NavigationTimeout, at.AddDays(-9), BotAccountRenewalCodes.NavigationTimeout,
                2, at.AddHours(2), TwitchSessionStates.Valid, at.AddDays(150), at, at.AddDays(-30), 6, 7),
            [BotAccountAlertReasons.TokenUnverified]));

        var response = await SendAsync(_factory, "GET", "/api/admin/bot-account");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var root = JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement;
        var renewal = root.GetProperty("renewal");
        Assert.Equal(
            ["available", "credentialVersion", "failureCount", "lastErrorCode", "lastRunOutcome", "lastSucceededAtUtc", "nextAttemptAtUtc",
                "renewerSeenAtUtc", "requestedAtUtc", "runStartedAtUtc", "secretSetAtUtc", "sessionExpiresAtUtc", "sessionState",
                "verifiedCredentialVersion"],
            renewal.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.Equal((6, 7, 2), (renewal.GetProperty("verifiedCredentialVersion").GetInt32(), renewal.GetProperty("credentialVersion").GetInt32(), renewal.GetProperty("failureCount").GetInt32()));
        Assert.Equal([BotAccountAlertReasons.TokenUnverified], root.GetProperty("alertReasons").EnumerateArray().Select(e => e.GetString()));
    }

    // ------------------------------------------------------------------------------------ AK114: alarm endpoint

    [Fact]
    public async Task AlarmEndpoint_IsAnonymous_PayloadFree_404WhileTheBotAccountIsOff()
    {
        var response = await _factory.CreateClient().GetAsync("/api/health/bot-account");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Empty(await response.Content.ReadAsStringAsync());
        Assert.Empty(_factory.BotAccount.ReceivedCalls());
    }

    [Theory]
    [InlineData(false, HttpStatusCode.OK)]
    [InlineData(true, HttpStatusCode.ServiceUnavailable)]
    public async Task AlarmEndpoint_AnswersByTheAlertReasons_WithoutPayload(bool alarming, HttpStatusCode expected)
    {
        _factory.BotAccount.GetAsync(Arg.Any<CancellationToken>()).Returns(State(alarming ? [BotAccountAlertReasons.RenewerSilent] : []));
        using var factory = _factory.WithBotAccountEnabled();

        var response = await factory.CreateClient().GetAsync("/api/health/bot-account");

        Assert.Equal(expected, response.StatusCode);
        Assert.Empty(await response.Content.ReadAsStringAsync());
    }

    // AK114 counter-check: /api/health answers in every bot state exactly as without a bot.
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ApiHealth_IgnoresTheBotAccount(bool workerConnected)
    {
        _factory.WorkerHealth.ReadAsync(Arg.Any<CancellationToken>())
            .Returns(new WorkerHealthSnapshot(workerConnected, null, null, TwitchLastFrameUtc: DateTime.UtcNow));
        _factory.BotAccount.GetAsync(Arg.Any<CancellationToken>()).Returns(State([BotAccountAlertReasons.TokenExpiring, BotAccountAlertReasons.RenewalFailed]));
        using var factory = RenewalHost();

        var health = await factory.CreateClient().GetAsync("/api/health");
        var bot = await factory.CreateClient().GetAsync("/api/health/bot-account");

        Assert.Equal(workerConnected ? HttpStatusCode.OK : HttpStatusCode.ServiceUnavailable, health.StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, bot.StatusCode);
    }

    // ------------------------------------------------------------------------------------ helpers

    private WebApplicationFactory<Program> RenewalHost(Action<IWebHostBuilder>? configure = null)
    {
        var factory = _factory.WithBotAccountRenewalEnabled(configure);
        Holder(factory).Set(BotAccountRenewerSecret.HashHex(_secret));

        // Building the host loaded the holder through the service once (Program.cs, all switches on); pinned once here,
        // then forgotten, so every test sees only the calls of its own requests.
        if (factory.Services.GetRequiredService<BotAccountOptions>().Renewal.Enabled
            && factory.Services.GetRequiredService<WishOptions>().Enabled
            && factory.Services.GetRequiredService<BotAccountOptions>().Enabled)
        {
            _factory.BotAccountRenewal.Received(1).RefreshSecretHolderAsync(Arg.Any<CancellationToken>());
        }

        _factory.BotAccountRenewal.ClearReceivedCalls();
        return factory;
    }

    private static BotAccountRenewerSecretHolder Holder(WebApplicationFactory<Program> factory) =>
        factory.Services.GetRequiredService<BotAccountRenewerSecretHolder>();

    private static BotAccountStateDto State(IReadOnlyList<string> reasons) =>
        new(true, BotAccountStatus.Valid, null, null, "01BOT", null, null, false, null, BotAccountRenewalStateDto.Empty(true), reasons);

    private static string NewSecret() =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static async Task<string?> ReadErrorCodeAsync(HttpResponseMessage response) =>
        JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.GetProperty("errorCode").GetString();

    private static async Task<HttpResponseMessage> SendAsync(
        WebApplicationFactory<Program> factory,
        string method,
        string path,
        string? body = null,
        string? bearer = null,
        string? userId = Admin,
        string? origin = null,
        string? authorization = null)
    {
        // Machine-route callers default to no session; the admin routes default to the admin's.
        if (path.StartsWith("/api/internal", StringComparison.Ordinal) && userId == Admin && bearer is not null)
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
        else if (authorization is not null)
        {
            request.Headers.TryAddWithoutValidation("Authorization", authorization);
        }

        if (origin is not null)
        {
            request.Headers.Add("Origin", origin);
        }

        if (body is not null)
        {
            request.Content = new StringContent(body, Encoding.UTF8, "application/json");
        }

        return await client.SendAsync(request);
    }
}
