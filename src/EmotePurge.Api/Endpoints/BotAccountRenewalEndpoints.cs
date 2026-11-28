using System.Text.Json;
using EmotePurge.Api.Auth;
using EmotePurge.Api.RateLimiting;
using EmotePurge.Api.Validation;
using EmotePurge.Core.Entities;
using EmotePurge.Core.Services;
using Microsoft.AspNetCore.Http.Features;

namespace EmotePurge.Api.Endpoints;

/// <summary>
/// The renewer's machine route (#487, plan 2.13, spec 18.5): <c>/api/internal/bot-account/renewal</c>, outbound only
/// (renewer → API over HTTPS). No session, no CORS, no <c>RequireAuthorization</c>: <see cref="BotAccountRenewerAuthorizationFilter"/>
/// answers 404 while a switch is off and 401 without the current secret, and the policy
/// <see cref="RateLimitPolicyNames.BotAccountRenewer"/> keeps a reserved bucket for the renewer (Revision 5, S5-1).
/// <para>
/// No route returns a token, a seal, the secret or a cookie; the bodies carry nothing but the JWT, codes and instants.
/// Every answer except the run claim is body-less. A body is read only after the filter (see there), capped at
/// <see cref="MaxBodyBytes"/>, and a malformed one is 400 <c>invalid_request_body</c> without any write. The body never
/// appears in a log line.
/// </para>
/// </summary>
public static class BotAccountRenewalEndpoints
{
    /// <summary>A body never needs more than a JWT (at most 8 KB) and a few codes and instants.</summary>
    internal const int MaxBodyBytes = 16 * 1024;

    // The renewer's version string is accepted for diagnosis but not stored; bounded so it cannot carry anything bulky.
    private const int MaxRenewerVersionLength = 64;

    public static void MapBotAccountRenewalEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/internal/bot-account/renewal")
            .AddEndpointFilter<BotAccountRenewerAuthorizationFilter>()
            .RequireRateLimiting(RateLimitPolicyNames.BotAccountRenewer);

        group.MapPost("/tick", async (HttpContext httpContext, IBotAccountRenewalService renewal, CancellationToken ct) =>
        {
            var body = await ReadBodyAsync<BotAccountTickRequest>(httpContext.Request, ct);
            if (body is null
                || !IsSessionState(body.SessionState)
                || body.RenewerVersion is { Length: > MaxRenewerVersionLength })
            {
                return Results.BadRequest(new { errorCode = ApiErrorCodes.InvalidRequestBody });
            }

            var result = await renewal.TickAsync(
                BotAccountRenewerAuthorizationFilter.PresentedSecretHash(httpContext),
                new BotAccountTick(body.SessionState!, body.SessionExpiresAtUtc),
                ct);
            return result.Kind switch
            {
                BotAccountTickKind.Run => Results.Ok(new { runId = result.RunId, botSevenTvUserId = result.BotSevenTvUserId }),
                BotAccountTickKind.NothingToDo => Results.NoContent(),
                _ => Results.Unauthorized(),
            };
        });

        group.MapPost("/runs/{runId:guid}", async (
            Guid runId, HttpContext httpContext, IBotAccountRenewalService renewal, CancellationToken ct) =>
        {
            var body = await ReadBodyAsync<BotAccountRunResultRequest>(httpContext.Request, ct);
            if (body is null || !IsSessionState(body.SessionState) || !HasExactlyTokenOrCode(body))
            {
                return Results.BadRequest(new { errorCode = ApiErrorCodes.InvalidRequestBody });
            }

            var report = new BotAccountRunReport(body.Token, body.ErrorCode, body.SessionState!, body.SessionExpiresAtUtc);
            return await renewal.ReportRunAsync(BotAccountRenewerAuthorizationFilter.PresentedSecretHash(httpContext), runId, report, ct) switch
            {
                BotAccountRunReportOutcome.Acknowledged => Results.NoContent(),
                BotAccountRunReportOutcome.Stale => Results.Conflict(),
                _ => Results.Unauthorized(),
            };
        });
    }

    private static bool IsSessionState(string? value) => value is not null && TwitchSessionStates.All.Contains(value);

    // The JWT or a code the renewer may report, never both and never neither (spec 18.5).
    private static bool HasExactlyTokenOrCode(BotAccountRunResultRequest body) => (body.Token, body.ErrorCode) switch
    {
        ({ Length: > 0 and <= BotAccountJwt.MaxLength }, null) => true,
        (null, { } code) => BotAccountRenewalCodes.ReportableByRenewer.Contains(code),
        _ => false,
    };

    // Null for anything that is not a JSON object of the expected shape within the size cap; never throws for client
    // input, and never logs what it read.
    private static async Task<T?> ReadBodyAsync<T>(HttpRequest request, CancellationToken cancellationToken)
        where T : class
    {
        if (!request.HasJsonContentType() || request.ContentLength is > MaxBodyBytes)
        {
            return null;
        }

        if (request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } sizeLimit)
        {
            sizeLimit.MaxRequestBodySize = MaxBodyBytes;
        }

        try
        {
            return await request.ReadFromJsonAsync<T>(cancellationToken);
        }
        catch (Exception ex) when (ex is JsonException or BadHttpRequestException or InvalidOperationException)
        {
            return null;
        }
    }
}

/// <summary>Body of <c>POST tick</c>.</summary>
/// <param name="SessionState">One of <see cref="TwitchSessionStates"/>.</param>
/// <param name="SessionExpiresAtUtc">The cookie file's conservative session expiry; null without a valid file.</param>
/// <param name="RenewerVersion">The renewer's version, for diagnosis only; not stored.</param>
internal sealed record BotAccountTickRequest(string? SessionState, DateTime? SessionExpiresAtUtc, string? RenewerVersion);

/// <summary>
/// Body of <c>POST runs/{runId}</c>: the JWT <b>or</b> an error code, and separately the session state and expiry. A class
/// rather than a record, so there is no generated <c>ToString</c> that would print the token.
/// </summary>
internal sealed class BotAccountRunResultRequest
{
    public string? Token { get; init; }

    public string? ErrorCode { get; init; }

    public string? SessionState { get; init; }

    public DateTime? SessionExpiresAtUtc { get; init; }

    public override string ToString() => nameof(BotAccountRunResultRequest);
}
