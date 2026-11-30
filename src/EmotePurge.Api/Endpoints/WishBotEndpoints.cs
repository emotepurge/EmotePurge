using EmotePurge.Api.Auth;
using EmotePurge.Api.RateLimiting;
using EmotePurge.Api.Validation;
using EmotePurge.Core.Services;

namespace EmotePurge.Api.Endpoints;

/// <summary>
/// The channel routes of the wish bot mode (#487 plan 2.9) under <c>/api/channels/{channelName}/wishes/bot</c>, mapped
/// onto the wish group, so the group's ladder (400 name, 401/403 manager) runs first. Handlers only translate; the
/// service decides. <c>GET</c> reads, <c>activate</c> sits behind <see cref="WishBotActivationAuthorizationFilter"/>
/// (E24) and records a request the worker confirms (202), <c>activation</c> is the same behind two expected
/// identities (#488), <c>DELETE …/request</c> withdraws a pending request only, <c>DELETE</c> sits behind
/// <see cref="WishSettingsAuthorizationFilter"/> (D7) and switches the bot off (204), also with <c>BotAccount:Enabled</c>
/// off. The literal <c>bot</c> never collides with <c>{id:long}</c>.
/// </summary>
internal static class WishBotEndpoints
{
    public static void MapWishBotEndpoints(RouteGroupBuilder group)
    {
        group.MapGet("/bot", async (
            string channelName,
            HttpContext httpContext,
            WishOptions options,
            IWishBotService wishBot,
            IChannelAccessService channelAccess,
            CancellationToken ct,
            bool includeOwner = false) =>
        {
            if (!options.Enabled)
            {
                return WishesDisabled();
            }

            var principal = httpContext.User.TryBuildTwitchPrincipal();
            if (principal is null)
            {
                return Results.Unauthorized();
            }

            var caller = new WishBotCaller(
                principal.TwitchUserId, channelAccess.IsGlobalAdmin(principal), channelAccess.IsGlobalAdminById(principal));
            var state = await wishBot.GetChannelAsync(channelName, caller, includeOwner, ct);
            return state is null
                ? Results.NotFound(new { errorCode = ApiErrorCodes.ChannelNotFound })
                : Results.Ok(state);
        })
        .RequireRateLimiting(RateLimitPolicyNames.InteractiveRead);

        group.MapPost("/bot/activate", async (
            string channelName,
            HttpContext httpContext,
            WishOptions options,
            IWishBotService wishBot,
            CancellationToken ct) =>
        {
            if (!options.Enabled)
            {
                return WishesDisabled();
            }

            var actor = httpContext.User.TryBuildAuditActor();
            if (actor is null)
            {
                return Results.Unauthorized();
            }

            var result = await wishBot.ActivateAsync(
                channelName, actor, WishBotActivationAuthorizationFilter.CheckedTwitchChannelIdOf(httpContext), ct);
            return result.IsSuccess
                ? Results.Json(new { activationPending = true }, statusCode: StatusCodes.Status202Accepted)
                : WishEndpoints.MapResult(result, StatusCodes.Status202Accepted);
        })
        .AddEndpointFilter<WishBotActivationAuthorizationFilter>()
        .RequireRateLimiting(RateLimitPolicyNames.Bookkeeping);

        // Plan 488 2.1 (b): the guarded activation. Same filter ladder as `activate`; the body names the two identities the
        // browser acted on, and the 202 carries the stored request stamp the browser then watches and may withdraw.
        group.MapPost("/bot/activation", async (
            string channelName,
            WishBotActivationBody? body,
            HttpContext httpContext,
            WishOptions options,
            IWishBotService wishBot,
            CancellationToken ct) =>
        {
            if (!options.Enabled)
            {
                return WishesDisabled();
            }

            if (body is not { ExpectedBotSevenTvUserId: { Length: > 0 } botId, ExpectedTwitchChannelId: { Length: > 0 } twitchId })
            {
                return Results.BadRequest(new { errorCode = ApiErrorCodes.InvalidRequestBody });
            }

            var actor = httpContext.User.TryBuildAuditActor();
            if (actor is null)
            {
                return Results.Unauthorized();
            }

            var result = await wishBot.ActivateGuardedAsync(
                channelName, actor, botId, twitchId, WishBotActivationAuthorizationFilter.CheckedTwitchChannelIdOf(httpContext), ct);
            return result.IsSuccess && result.ActivationRequestedAtUtc is { } requestedAt
                ? Results.Json(
                    new { activationPending = true, activationRequestedAtUtc = requestedAt },
                    statusCode: StatusCodes.Status202Accepted)
                : WishEndpoints.MapResult(result, StatusCodes.Status202Accepted);
        })
        .AddEndpointFilter<WishBotActivationAuthorizationFilter>()
        .RequireRateLimiting(RateLimitPolicyNames.Bookkeeping);

        // Plan 488 2.1 (c): withdraws a pending request, never an activation. Deliberately without the settings filter
        // (which would answer a moderator 403 after the bot was confirmed): the service answers 409 from the stored row.
        // `requestedAtUtc` is the DTO's string, passed through; a missing or unreadable value is a 400.
        group.MapDelete("/bot/request", async (
            string channelName,
            string? requestedAtUtc,
            HttpContext httpContext,
            WishOptions options,
            IWishBotService wishBot,
            CancellationToken ct) =>
        {
            if (!options.Enabled)
            {
                return WishesDisabled();
            }

            if (!DateTime.TryParse(
                    requestedAtUtc,
                    System.Globalization.CultureInfo.InvariantCulture,
                    System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal,
                    out var requestedAt))
            {
                return Results.BadRequest(new { errorCode = ApiErrorCodes.InvalidRequestBody });
            }

            var actor = httpContext.User.TryBuildAuditActor();
            if (actor is null)
            {
                return Results.Unauthorized();
            }

            var result = await wishBot.WithdrawRequestAsync(channelName, actor, requestedAt, ct);
            return result.IsSuccess ? Results.NoContent() : WishEndpoints.MapResult(result, StatusCodes.Status204NoContent);
        })
        .RequireRateLimiting(RateLimitPolicyNames.Bookkeeping);

        group.MapDelete("/bot", async (
            string channelName,
            HttpContext httpContext,
            WishOptions options,
            IWishBotService wishBot,
            IChannelAccessService channelAccess,
            CancellationToken ct) =>
        {
            if (!options.Enabled)
            {
                return WishesDisabled();
            }

            var principal = httpContext.User.TryBuildTwitchPrincipal();
            var actor = httpContext.User.TryBuildAuditActor();
            if (principal is null || actor is null)
            {
                return Results.Unauthorized();
            }

            var result = await wishBot.DeactivateAsync(channelName, actor, channelAccess.IsGlobalAdmin(principal), ct);
            return result.IsSuccess ? Results.NoContent() : WishEndpoints.MapResult(result, StatusCodes.Status204NoContent);
        })
        .AddEndpointFilter<WishSettingsAuthorizationFilter>()
        .RequireRateLimiting(RateLimitPolicyNames.Bookkeeping);
    }

    private static IResult WishesDisabled() =>
        Results.NotFound(new { errorCode = ApiErrorCodes.WishesDisabled });
}

/// <summary>The body of <c>POST …/wishes/bot/activation</c>: both identities are required, and there is no token field.</summary>
internal sealed record WishBotActivationBody(string? ExpectedBotSevenTvUserId, string? ExpectedTwitchChannelId);
