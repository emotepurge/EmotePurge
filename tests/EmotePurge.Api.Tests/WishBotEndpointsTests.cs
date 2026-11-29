using System.Net;
using System.Text;
using System.Text.Json;
using EmotePurge.Api.Validation;
using EmotePurge.Core.Entities;
using EmotePurge.Core.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using NSubstitute;
using Xunit;

namespace EmotePurge.Api.Tests;

/// <summary>
/// The channel routes of the wish bot mode (#487 plan 2.9, T7) over the real pipeline: the activation filter's ladder
/// (switches, admin by id, then the service's decision as 403, 403 or 503) behind the manager filter (AK82, AK85
/// activation part), the settings filter in front of <c>DELETE …/wishes/bot</c>, the handlers' status codes, the read's
/// wire shape, <c>bot-remove</c> and <c>recheck</c> (AK84 route part), and <c>wishBotModeAvailable</c> on
/// <c>/permissions</c>. The group ladder (400, 401, 403, the switch's 404) of these routes runs in
/// <see cref="WishEndpointsTests"/>.
/// </summary>
public class WishBotEndpointsTests : IClassFixture<ApiFactory>
{
    private const string Channel = "handofblood";
    private const string Manager = "manager-1";
    private const string ActivatePath = $"/api/channels/{Channel}/wishes/bot/activate";
    private const string ActivationPath = $"/api/channels/{Channel}/wishes/bot/activation";
    private const string WithdrawPath = $"/api/channels/{Channel}/wishes/bot/request";
    private const string Stamp = "2026-11-29T10:00:00.123456Z";
    private const string ActivationBody = """{"expectedBotSevenTvUserId":"01BOT","expectedTwitchChannelId":"1001"}""";
    private const string BotPath = $"/api/channels/{Channel}/wishes/bot";

    private readonly ApiFactory _factory;

    public WishBotEndpointsTests(ApiFactory factory)
    {
        _factory = factory;
        _factory.WishBot.ClearReceivedCalls();
        _factory.Wishes.ClearReceivedCalls();
        _factory.ChannelAccess.ClearReceivedCalls();

        _factory.ChannelAccess.CanManageChannelAsync(Arg.Any<TwitchPrincipalInfo>(), Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(true);
        _factory.ChannelAccess.IsGlobalAdmin(Arg.Any<TwitchPrincipalInfo>()).Returns(false);
        _factory.ChannelAccess.IsGlobalAdminById(Arg.Any<TwitchPrincipalInfo>()).Returns(false);
        _factory.Wishes.CanChangeSettingsAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Any<bool>(), Arg.Any<CancellationToken>())
            .Returns(true);
        _factory.WishBot.CheckActivationAccessAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(new WishBotActivationCheck(WishBotActivationAccess.Allowed, "1001"));
        _factory.WishBot.ActivateAsync(Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<string?>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.Success));
        _factory.WishBot.DeactivateAsync(Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<bool>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.Success));
        _factory.WishBot.ActivateGuardedAsync(
                Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<string>(), Arg.Any<string>(), Arg.Any<string?>(), Arg.Any<CancellationToken>())
            .Returns(new WishCommandResult(WishOutcome.Success, ActivationRequestedAtUtc: DateTime.Parse(Stamp, null, System.Globalization.DateTimeStyles.AdjustToUniversal)));
        _factory.WishBot.WithdrawRequestAsync(Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<DateTime>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.Success));
    }

    // ---- POST …/wishes/bot/activation (#488): same filter ladder as activate, plus the body contract ----

    [Fact]
    public async Task Activation_BotSwitchOff_SkipsTheFilter_AndTheHandlerAnswers409()
    {
        _factory.WishBot.ActivateGuardedAsync(
                Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<string>(), Arg.Any<string>(), Arg.Any<string?>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.BotUnavailable));

        var response = await SendAsync(_factory, "POST", ActivationPath, ActivationBody);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        await _factory.WishBot.DidNotReceiveWithAnyArgs().CheckActivationAccessAsync(default!, default!, default);
    }

    [Fact]
    public async Task Activation_WishesOff_Answers404()
    {
        using var enabled = BotEnabled();
        using var off = enabled.WithWebHostBuilder(b => b.UseSetting("Wishes:Enabled", "false"));

        var response = await SendAsync(off, "POST", ActivationPath, ActivationBody);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishesDisabled, await ReadErrorCodeAsync(response));
        Assert.Empty(_factory.WishBot.ReceivedCalls());
    }

    [Theory]
    [InlineData(WishBotActivationAccess.NotListed, HttpStatusCode.Forbidden, ApiErrorCodes.WishBotChannelNotListed)]
    [InlineData(WishBotActivationAccess.Forbidden, HttpStatusCode.Forbidden, ApiErrorCodes.WishBotActivationForbidden)]
    [InlineData(WishBotActivationAccess.EditorUnavailable, HttpStatusCode.ServiceUnavailable, ApiErrorCodes.ForeignChannelSevenTvUnavailable)]
    public async Task Activation_TheSameFiltersRefusals(WishBotActivationAccess access, HttpStatusCode status, string code)
    {
        using var enabled = BotEnabled();
        _factory.WishBot.CheckActivationAccessAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(new WishBotActivationCheck(access, "1001"));

        var response = await SendAsync(enabled, "POST", ActivationPath, ActivationBody);

        Assert.Equal(status, response.StatusCode);
        Assert.Equal(code, await ReadErrorCodeAsync(response));
        await _factory.WishBot.DidNotReceiveWithAnyArgs().ActivateGuardedAsync(default!, default!, default!, default!, default, default);
    }

    [Fact]
    public async Task Activation_Allowed_Answers202WithTheStampAndHandsTheIdentitiesOn()
    {
        using var enabled = BotEnabled();

        var response = await SendAsync(enabled, "POST", ActivationPath, ActivationBody);

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.True(json.RootElement.GetProperty("activationPending").GetBoolean());
        Assert.Equal(Stamp, json.RootElement.GetProperty("activationRequestedAtUtc").GetString());
        await _factory.WishBot.Received(1).ActivateGuardedAsync(
            Channel, Arg.Is<AuditActor>(a => a.TwitchUserId == Manager), "01BOT", "1001", "1001", Arg.Any<CancellationToken>());
    }

    [Theory]
    [InlineData("")] // JSON content type, empty content
    [InlineData("{}")]
    [InlineData("""{"expectedBotSevenTvUserId":"01BOT"}""")]
    [InlineData("""{"expectedTwitchChannelId":"1001"}""")]
    [InlineData("""{"expectedBotSevenTvUserId":"","expectedTwitchChannelId":"1001"}""")]
    [InlineData("""{"expectedBotSevenTvUserId":"01BOT","expectedTwitchChannelId":5}""")]
    [InlineData("not json")]
    public async Task Activation_AMissingOrUnboundBody_Answers400InvalidRequestBody(string body)
    {
        using var enabled = BotEnabled();

        var response = await SendAsync(enabled, "POST", ActivationPath, body);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(ApiErrorCodes.InvalidRequestBody, await ReadErrorCodeAsync(response));
        await _factory.WishBot.DidNotReceiveWithAnyArgs().ActivateGuardedAsync(default!, default!, default!, default!, default, default);
    }

    [Fact]
    public async Task Activation_AccountChanged_Answers409()
    {
        using var enabled = BotEnabled();
        _factory.WishBot.ActivateGuardedAsync(
                Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<string>(), Arg.Any<string>(), Arg.Any<string?>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.BotAccountChanged));

        var response = await SendAsync(enabled, "POST", ActivationPath, ActivationBody);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishBotAccountChanged, await ReadErrorCodeAsync(response));
    }

    // The K4 route keeps its shape: an empty body, the old 202 body.
    [Fact]
    public async Task TheK4ActivateRoute_StillTakesNoBody_AndAnswersTheOldShape()
    {
        using var enabled = BotEnabled();

        var response = await SendAsync(enabled, "POST", ActivatePath);

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        Assert.Equal("""{"activationPending":true}""", await response.Content.ReadAsStringAsync());
        await _factory.WishBot.DidNotReceiveWithAnyArgs().ActivateGuardedAsync(default!, default!, default!, default!, default, default);
    }

    // ---- DELETE …/wishes/bot/request (#488): the manager filter only, the conflict comes from the service ----

    [Fact]
    public async Task Withdraw_Answers204_AndPassesTheStampUnchanged()
    {
        var response = await SendAsync(_factory, "DELETE", $"{WithdrawPath}?requestedAtUtc={Stamp}");

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        await _factory.WishBot.Received(1).WithdrawRequestAsync(
            Channel, Arg.Is<AuditActor>(a => a.TwitchUserId == Manager), DateTime.Parse(Stamp, null, System.Globalization.DateTimeStyles.AdjustToUniversal), Arg.Any<CancellationToken>());
    }

    [Theory]
    [InlineData("")]
    [InlineData("?requestedAtUtc=")]
    [InlineData("?requestedAtUtc=yesterday")]
    public async Task Withdraw_AMissingOrUnreadableStamp_Answers400(string query)
    {
        var response = await SendAsync(_factory, "DELETE", WithdrawPath + query);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(ApiErrorCodes.InvalidRequestBody, await ReadErrorCodeAsync(response));
        await _factory.WishBot.DidNotReceiveWithAnyArgs().WithdrawRequestAsync(default!, default!, default, default);
    }

    // The settings filter is not on this route: a moderator after the confirmation (the settings no longer allow them)
    // gets the service's 409, not the 403 the filter would have given, and the service is asked.
    [Fact]
    public async Task Withdraw_AModeratorAfterTheConfirmation_Answers409AlreadyActive_Not403()
    {
        _factory.Wishes.CanChangeSettingsAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Any<bool>(), Arg.Any<CancellationToken>())
            .Returns(false);
        _factory.WishBot.WithdrawRequestAsync(Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<DateTime>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.BotAlreadyActive));

        var response = await SendAsync(_factory, "DELETE", $"{WithdrawPath}?requestedAtUtc={Stamp}");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishBotAlreadyActive, await ReadErrorCodeAsync(response));
        await _factory.Wishes.DidNotReceiveWithAnyArgs().CanChangeSettingsAsync(default!, default!, default, default);
    }

    // The same moderator on DELETE …/wishes/bot still gets the settings filter's 403, and the service is not asked.
    [Fact]
    public async Task TheK4Delete_StillRefusesTheSameModerator_With403()
    {
        _factory.Wishes.CanChangeSettingsAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Any<bool>(), Arg.Any<CancellationToken>())
            .Returns(false);

        var response = await SendAsync(_factory, "DELETE", BotPath);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        await _factory.WishBot.DidNotReceiveWithAnyArgs().DeactivateAsync(default!, default!, default, default);
        await _factory.WishBot.DidNotReceiveWithAnyArgs().WithdrawRequestAsync(default!, default!, default, default);
    }

    // An enabled channel in the fallback (the account is unavailable): the same answer; the service decides on the row.
    [Fact]
    public async Task Withdraw_AnEnabledChannelInTheFallback_Answers409AlreadyActive()
    {
        _factory.WishBot.WithdrawRequestAsync(Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<DateTime>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.BotAlreadyActive));

        // The settings filter would have denied this caller (the stored activation restricts moderators).
        _factory.Wishes.CanChangeSettingsAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Any<bool>(), Arg.Any<CancellationToken>())
            .Returns(false);

        var response = await SendAsync(_factory, "DELETE", $"{WithdrawPath}?requestedAtUtc={Stamp}");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishBotAlreadyActive, await ReadErrorCodeAsync(response));
    }

    [Fact]
    public async Task Withdraw_AnotherStamp_Answers409StateConflict()
    {
        _factory.WishBot.WithdrawRequestAsync(Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<DateTime>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.StateConflict));

        var response = await SendAsync(_factory, "DELETE", $"{WithdrawPath}?requestedAtUtc={Stamp}");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishStateConflict, await ReadErrorCodeAsync(response));
    }

    [Fact]
    public async Task Withdraw_WishesOff_Answers404()
    {
        using var enabled = BotEnabled();
        using var off = enabled.WithWebHostBuilder(b => b.UseSetting("Wishes:Enabled", "false"));

        var response = await SendAsync(off, "DELETE", $"{WithdrawPath}?requestedAtUtc={Stamp}");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishesDisabled, await ReadErrorCodeAsync(response));
    }

    // ---- activate: the activation filter (E24, [W12]) ----

    // (1): with BotAccount:Enabled off the filter asks nothing; the handler answers the service's 409.
    [Fact]
    public async Task Activate_BotSwitchOff_SkipsTheFilter_AndTheHandlerAnswers409()
    {
        _factory.WishBot.ActivateAsync(Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<string?>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.BotUnavailable));

        var response = await SendAsync(_factory, "POST", ActivatePath);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishBotUnavailable, await ReadErrorCodeAsync(response));
        await _factory.WishBot.DidNotReceiveWithAnyArgs().CheckActivationAccessAsync(default!, default!, default);
        _factory.ChannelAccess.DidNotReceiveWithAnyArgs().IsGlobalAdminById(default!);
    }

    // (1) with the wishes off: the handler's 404, the filter asks nothing.
    [Fact]
    public async Task Activate_WishesOff_Answers404_WithoutAskingTheFilter()
    {
        using var enabled = BotEnabled();
        using var off = enabled.WithWebHostBuilder(b => b.UseSetting("Wishes:Enabled", "false"));

        var response = await SendAsync(off, "POST", ActivatePath);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishesDisabled, await ReadErrorCodeAsync(response));
        Assert.Empty(_factory.WishBot.ReceivedCalls());
    }

    // (2): a global admin by id passes without the service's decision (an unlisted channel included, AK85).
    [Fact]
    public async Task Activate_AnAdminById_Passes_WithoutTheServicesDecision()
    {
        using var enabled = BotEnabled();
        _factory.ChannelAccess.IsGlobalAdminById(Arg.Any<TwitchPrincipalInfo>()).Returns(true);

        var response = await SendAsync(enabled, "POST", ActivatePath);

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        await _factory.WishBot.DidNotReceiveWithAnyArgs().CheckActivationAccessAsync(default!, default!, default);
        await _factory.WishBot.Received(1).ActivateAsync(Channel, Arg.Is<AuditActor>(a => a.TwitchUserId == Manager), Arg.Is<string?>(id => id == null), Arg.Any<CancellationToken>());
    }

    // (3) to (5), AK82, AK85: the service's decision becomes 403, 403 or 503 (the only filter that answers 503); the
    // handler never runs.
    [Theory]
    [InlineData(WishBotActivationAccess.NotListed, HttpStatusCode.Forbidden, ApiErrorCodes.WishBotChannelNotListed)]
    [InlineData(WishBotActivationAccess.Forbidden, HttpStatusCode.Forbidden, ApiErrorCodes.WishBotActivationForbidden)]
    [InlineData(WishBotActivationAccess.EditorUnavailable, HttpStatusCode.ServiceUnavailable, ApiErrorCodes.ForeignChannelSevenTvUnavailable)]
    public async Task Activate_TheFiltersRefusals(WishBotActivationAccess access, HttpStatusCode status, string code)
    {
        using var enabled = BotEnabled();
        _factory.WishBot.CheckActivationAccessAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Any<CancellationToken>()).Returns(new WishBotActivationCheck(access, "1001"));

        var response = await SendAsync(enabled, "POST", ActivatePath);

        Assert.Equal(status, response.StatusCode);
        Assert.Equal(code, await ReadErrorCodeAsync(response));
        await _factory.WishBot.Received(1).CheckActivationAccessAsync(Channel, Manager, Arg.Any<CancellationToken>());
        await _factory.WishBot.DidNotReceiveWithAnyArgs().ActivateAsync(default!, default!, default, default);
    }

    [Fact]
    public async Task Activate_Allowed_Answers202ActivationPending()
    {
        using var enabled = BotEnabled();

        var response = await SendAsync(enabled, "POST", ActivatePath);

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        Assert.Equal("""{"activationPending":true}""", await response.Content.ReadAsStringAsync());
    }

    // E24 bound to the checked channel: a pass after (3) to (5) hands the Twitch id the service checked to the handler, an
    // empty one when no channel had the name, so the write can compare it under the channel lock.
    [Theory]
    [InlineData("1001", "1001")]
    [InlineData(null, "")]
    public async Task Activate_Allowed_HandsTheCheckedTwitchIdToTheHandler(string? checkedId, string handedOn)
    {
        using var enabled = BotEnabled();
        _factory.WishBot.CheckActivationAccessAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(new WishBotActivationCheck(WishBotActivationAccess.Allowed, checkedId));

        var response = await SendAsync(enabled, "POST", ActivatePath);

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        await _factory.WishBot.Received(1).ActivateAsync(
            Channel, Arg.Any<AuditActor>(), Arg.Is<string?>(id => id == handedOn), Arg.Any<CancellationToken>());
    }

    // AK82: an active bot mode answers 409 and leaves the activator.
    [Fact]
    public async Task Activate_AnActiveBotMode_Answers409AlreadyActive()
    {
        using var enabled = BotEnabled();
        _factory.WishBot.ActivateAsync(Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<string?>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.BotAlreadyActive));

        var response = await SendAsync(enabled, "POST", ActivatePath);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishBotAlreadyActive, await ReadErrorCodeAsync(response));
    }

    // Filter order (rule 11): the name's 400, the session's 401 and the manager filter's 403 before the activation
    // filter; a 7TV editor without a Twitch role never reaches the editor question (E24).
    [Theory]
    [InlineData("bad-name", Manager, true, HttpStatusCode.BadRequest)]
    [InlineData(Channel, null, true, HttpStatusCode.Unauthorized)]
    [InlineData(Channel, Manager, false, HttpStatusCode.Forbidden)]
    public async Task Activate_TheGroupLadderRunsFirst(string channel, string? userId, bool manages, HttpStatusCode status)
    {
        using var enabled = BotEnabled();
        _factory.ChannelAccess.CanManageChannelAsync(Arg.Any<TwitchPrincipalInfo>(), Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(manages);

        var response = await SendAsync(enabled, "POST", $"/api/channels/{channel}/wishes/bot/activate", userId: userId);

        Assert.Equal(status, response.StatusCode);
        Assert.Empty(_factory.WishBot.ReceivedCalls());
        _factory.ChannelAccess.DidNotReceiveWithAnyArgs().IsGlobalAdminById(default!);
    }

    // ---- DELETE …/wishes/bot: the settings filter (D7) ----

    [Fact]
    public async Task Deactivate_TheSettingsFilterRefuses_403Restricted_WithoutTheService()
    {
        _factory.Wishes.CanChangeSettingsAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Any<bool>(), Arg.Any<CancellationToken>())
            .Returns(false);

        var response = await SendAsync(_factory, "DELETE", BotPath);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishSettingsRestricted, await ReadErrorCodeAsync(response));
        await _factory.WishBot.DidNotReceiveWithAnyArgs().DeactivateAsync(default!, default!, default, default);
    }

    // Reachable with BotAccount:Enabled off (this factory's default): rollback path (b).
    [Fact]
    public async Task Deactivate_Answers204_AndHandsTheAdminFlagOn()
    {
        _factory.ChannelAccess.IsGlobalAdmin(Arg.Any<TwitchPrincipalInfo>()).Returns(true);

        var response = await SendAsync(_factory, "DELETE", BotPath);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        await _factory.WishBot.Received(1).DeactivateAsync(Channel, Arg.Is<AuditActor>(a => a.TwitchUserId == Manager), true, Arg.Any<CancellationToken>());
    }

    // D7 behind the lock: a confirmation between filter and lock answers the same 403.
    [Fact]
    public async Task Deactivate_RestrictedBehindTheLock_Answers403()
    {
        _factory.WishBot.DeactivateAsync(Arg.Any<string>(), Arg.Any<AuditActor>(), Arg.Any<bool>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.SettingsRestricted));

        var response = await SendAsync(_factory, "DELETE", BotPath);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishSettingsRestricted, await ReadErrorCodeAsync(response));
    }

    // ---- GET …/wishes/bot ----

    [Fact]
    public async Task Get_AnswersTheSpecShape_AndHandsTheCallersFlagsOn()
    {
        _factory.ChannelAccess.IsGlobalAdmin(Arg.Any<TwitchPrincipalInfo>()).Returns(true);
        _factory.WishBot.GetChannelAsync(Arg.Any<string>(), Arg.Any<WishBotCaller>(), Arg.Any<bool>(), Arg.Any<CancellationToken>())
            .Returns(new WishBotChannelDto(
                true, true, false, true, new DateTime(2026, 11, 25, 10, 0, 0, DateTimeKind.Utc), WishBotChannelReasons.InvitationNotAccepted,
                null, true, WishBotChannelReasons.InvitationPending, null, null, null, "01BOT", "fallback", "1001", null, WishBotOwnerLookup.Skipped));

        var response = await SendAsync(_factory, "GET", BotPath);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(
            ["activatedAtUtc", "activatedByLogin", "activationError", "activationPending", "activationRequestedAtUtc", "available",
                "botSevenTvUserId", "canActivate", "canDeactivate", "editorCheckedAtUtc", "enabled", "listed", "mode", "ownerLookup",
                "ownerSevenTvUserId", "suspendedReason", "twitchChannelId"],
            json.RootElement.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.Equal("invitation_not_accepted", json.RootElement.GetProperty("activationError").GetString());
        Assert.Equal("invitation_pending", json.RootElement.GetProperty("suspendedReason").GetString());
        Assert.Equal(JsonValueKind.Null, json.RootElement.GetProperty("canActivate").ValueKind);
        await _factory.WishBot.Received(1).GetChannelAsync(Channel, new WishBotCaller(Manager, true, false), false, Arg.Any<CancellationToken>());
    }

    // The wire form of includeOwner: absent is false (no 7TV call), true is handed on, case-insensitive like every bool.
    [Theory]
    [InlineData("", false)]
    [InlineData("?includeOwner=true", true)]
    [InlineData("?includeOwner=false", false)]
    public async Task Get_IncludeOwner_ReachesTheServiceAsTheQueryParameter(string query, bool expected)
    {
        _factory.ChannelAccess.IsGlobalAdmin(Arg.Any<TwitchPrincipalInfo>()).Returns(true);
        _factory.WishBot.GetChannelAsync(Arg.Any<string>(), Arg.Any<WishBotCaller>(), Arg.Any<bool>(), Arg.Any<CancellationToken>())
            .Returns(new WishBotChannelDto(
                true, true, true, false, null, null, true, true, null, null, null, null, "01BOT",
                "bot", "1001", expected ? "01OWNER" : null, expected ? WishBotOwnerLookup.Ok : WishBotOwnerLookup.Skipped));

        var response = await SendAsync(_factory, "GET", BotPath + query);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("bot", json.RootElement.GetProperty("mode").GetString());
        Assert.Equal("1001", json.RootElement.GetProperty("twitchChannelId").GetString());
        Assert.Equal(expected ? "ok" : "skipped", json.RootElement.GetProperty("ownerLookup").GetString());
        await _factory.WishBot.Received(1).GetChannelAsync(Channel, Arg.Any<WishBotCaller>(), expected, Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Get_AnUnknownChannel_Answers404ChannelNotFound()
    {
        _factory.WishBot.GetChannelAsync(Arg.Any<string>(), Arg.Any<WishBotCaller>(), Arg.Any<bool>(), Arg.Any<CancellationToken>())
            .Returns((WishBotChannelDto?)null);

        var response = await SendAsync(_factory, "GET", BotPath);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal(ApiErrorCodes.ChannelNotFound, await ReadErrorCodeAsync(response));
    }

    // ---- bot-remove and recheck (AK84 route part) ----

    [Fact]
    public async Task BotRemove_Answers202WithTheWish_AndPassesTheCaptureAccess()
    {
        var access = new WishCaptureAccess("channel-id", "123", IdConfirmed: true);
        _factory.ChannelAccess.ResolveWishCaptureAccessAsync(Arg.Any<TwitchPrincipalInfo>(), Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(access);
        _factory.Wishes.RequestBotRemovalAsync(Arg.Any<string>(), Arg.Any<long>(), Arg.Any<AuditActor>(), Arg.Any<WishCaptureAccess?>(), Arg.Any<CancellationToken>())
            .Returns(new WishCommandResult(WishOutcome.Success, Wish: Wish()));

        var response = await SendAsync(_factory, "POST", $"/api/channels/{Channel}/wishes/7/bot-remove");

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(7, json.RootElement.GetProperty("id").GetInt64());
        await _factory.Wishes.Received(1).RequestBotRemovalAsync(Channel, 7, Arg.Any<AuditActor>(), access, Arg.Any<CancellationToken>());
    }

    [Theory]
    [InlineData(WishOutcome.NotBotOwned, ApiErrorCodes.WishNotBotOwned)]
    [InlineData(WishOutcome.StartUnconfirmed, ApiErrorCodes.WishStartUnconfirmed)]
    [InlineData(WishOutcome.BotUnavailable, ApiErrorCodes.WishBotUnavailable)]
    [InlineData(WishOutcome.StateConflict, ApiErrorCodes.WishStateConflict)]
    public async Task BotRemove_Refusals_Are409(WishOutcome outcome, string code)
    {
        _factory.Wishes.RequestBotRemovalAsync(Arg.Any<string>(), Arg.Any<long>(), Arg.Any<AuditActor>(), Arg.Any<WishCaptureAccess?>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(outcome));

        var response = await SendAsync(_factory, "POST", $"/api/channels/{Channel}/wishes/7/bot-remove");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal(code, await ReadErrorCodeAsync(response));
    }

    [Fact]
    public async Task Recheck_Answers200WithTheWish_AndPassesTheCaptureAccess()
    {
        var access = new WishCaptureAccess("channel-id", "123", IdConfirmed: false);
        _factory.ChannelAccess.ResolveWishCaptureAccessAsync(Arg.Any<TwitchPrincipalInfo>(), Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(access);
        _factory.Wishes.RecheckAsync(Arg.Any<string>(), Arg.Any<long>(), Arg.Any<AuditActor>(), Arg.Any<WishCaptureAccess?>(), Arg.Any<CancellationToken>())
            .Returns(new WishCommandResult(WishOutcome.Success, Wish: Wish()));

        var response = await SendAsync(_factory, "POST", $"/api/channels/{Channel}/wishes/7/recheck");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        await _factory.Wishes.Received(1).RecheckAsync(Channel, 7, Arg.Any<AuditActor>(), access, Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Recheck_ASetChange_Answers409BotSetChanged()
    {
        _factory.Wishes.RecheckAsync(Arg.Any<string>(), Arg.Any<long>(), Arg.Any<AuditActor>(), Arg.Any<WishCaptureAccess?>(), Arg.Any<CancellationToken>())
            .Returns(WishCommandResult.Of(WishOutcome.BotSetChanged));

        var response = await SendAsync(_factory, "POST", $"/api/channels/{Channel}/wishes/7/recheck");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal(ApiErrorCodes.WishBotSetChanged, await ReadErrorCodeAsync(response));
    }

    // ---- /permissions: wishBotModeAvailable ----

    // A switch off reads nothing (Befund 19).
    [Fact]
    public async Task Permissions_WithTheBotSwitchOff_AreFalse_WithoutARead()
    {
        var flag = await ReadModeAvailableAsync(_factory);

        Assert.False(flag);
        await _factory.WishBot.DidNotReceiveWithAnyArgs().IsModeAvailableAsync(default!, default, default);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public async Task Permissions_WithBothSwitchesOn_AreTheServicesAnswer_WithTheAdminByIdFlag(bool available, bool adminById)
    {
        using var enabled = BotEnabled();
        _factory.ChannelAccess.IsGlobalAdminById(Arg.Any<TwitchPrincipalInfo>()).Returns(adminById);
        _factory.WishBot.IsModeAvailableAsync(Arg.Any<string>(), Arg.Any<bool>(), Arg.Any<CancellationToken>()).Returns(available);

        Assert.Equal(available, await ReadModeAvailableAsync(enabled));
        await _factory.WishBot.Received(1).IsModeAvailableAsync(Channel, adminById, Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Permissions_ForANonManager_AreFalse_WithoutARead()
    {
        using var enabled = BotEnabled();
        _factory.ChannelAccess.CanManageChannelAsync(Arg.Any<TwitchPrincipalInfo>(), Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(false);

        Assert.False(await ReadModeAvailableAsync(enabled));
        await _factory.WishBot.DidNotReceiveWithAnyArgs().IsModeAvailableAsync(default!, default, default);
    }

    // ---- helpers ----

    private WebApplicationFactory<Program> BotEnabled() => _factory.WithBotAccountEnabled();

    private static async Task<bool> ReadModeAvailableAsync(WebApplicationFactory<Program> factory)
    {
        var response = await SendAsync(factory, "GET", $"/api/channels/{Channel}/permissions");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("wishBotModeAvailable").GetBoolean();
    }

    private static async Task<string?> ReadErrorCodeAsync(HttpResponseMessage response)
    {
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("errorCode").GetString();
    }

    private static async Task<HttpResponseMessage> SendAsync(
        WebApplicationFactory<Program> factory, string method, string path, string? body = null, string? userId = Manager)
    {
        var client = factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
        var request = new HttpRequestMessage(new HttpMethod(method), path);
        if (userId is not null)
        {
            request.Headers.Add(TestAuthHandler.UserIdHeader, userId);
            request.Headers.Add(TestAuthHandler.LoginHeader, "someuser");
        }

        if (body is not null)
        {
            request.Content = new StringContent(body, Encoding.UTF8, "application/json");
        }

        return await client.SendAsync(request);
    }

    private static WishDto Wish() => new(
        Id: 7,
        SevenTvEmoteId: "01H0000000000000000000000A",
        EmoteName: "Kappa",
        Alias: "Kappa",
        Source: WishSource.Manual,
        Status: WishStatus.Presented,
        StatusReason: WishStatusReason.Protected,
        RequesterLogin: null,
        DurationDays: 30,
        CreatedAtUtc: new DateTime(2026, 11, 1, 10, 0, 0, DateTimeKind.Utc),
        ApprovedAtUtc: new DateTime(2026, 11, 1, 11, 0, 0, DateTimeKind.Utc),
        StartsAtUtc: new DateTime(2026, 11, 2, 10, 0, 0, DateTimeKind.Utc),
        StartsAtAuthoritative: true,
        ProbationStartsAtUtc: null,
        ExpiresAtUtc: new DateTime(2026, 12, 2, 10, 0, 0, DateTimeKind.Utc),
        EndedAtUtc: null,
        SlotId: "slot-1",
        SlotAddedAtUtc: null,
        ImageUrl: null,
        LinkOrigin: WishLinkOrigin.Bot,
        ExtensionCount: 0,
        Permanent: false,
        BotOwned: true,
        BotWritePending: false,
        BotNextAttemptAtUtc: null,
        RemovalQueuedAtUtc: new DateTime(2026, 11, 25, 10, 0, 0, DateTimeKind.Utc),
        Mode: "bot");
}
