using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// The renewer's side of the machine route <c>/api/internal/bot-account/renewal</c> (plan #487 2.13, spec 18.5; contract
/// of T16 in <c>BotAccountRenewalEndpoints.cs</c>): <c>POST tick</c> and <c>POST runs/{runId}</c> with
/// <c>Authorization: Bearer</c> and the machine secret. Outbound only.
/// </summary>
public interface IBotAccountRenewalApiClient
{
    Task<BotAccountApiTick> TickAsync(string sessionState, DateTime? sessionExpiresAtUtc, CancellationToken cancellationToken = default);

    /// <summary>One attempt of <c>POST runs/{runId}</c>: the JWT <b>or</b> an error code, and separately the session state and expiry.</summary>
    Task<BotAccountApiAnswer> ReportRunAsync(
        Guid runId, string? token, string? errorCode, string sessionState, DateTime? sessionExpiresAtUtc,
        CancellationToken cancellationToken = default);
}

/// <summary>How the API answered, reduced to what the renewer acts on.</summary>
public enum BotAccountApiAnswer
{
    /// <summary>204 (tick: nothing to do; result: acknowledged).</summary>
    NoContent,

    /// <summary>200 with a run (tick only).</summary>
    Run,

    /// <summary>404: a switch at the API is off (or the route does not exist).</summary>
    NotFound,

    /// <summary>401: the secret is not the current one.</summary>
    Unauthorized,

    /// <summary>409: the result is stale (fence, spec 18.4).</summary>
    Conflict,

    /// <summary>400: the API rejected the body.</summary>
    Rejected,

    /// <summary>No answer, a 429 or a 5xx: worth another attempt.</summary>
    Unavailable,
}

/// <summary>The answer to <c>tick</c>; <see cref="RunId"/> and <see cref="BotSevenTvUserId"/> only with <see cref="BotAccountApiAnswer.Run"/>.</summary>
public sealed record BotAccountApiTick(BotAccountApiAnswer Answer, Guid? RunId = null, string? BotSevenTvUserId = null);

/// <summary>
/// The typed client. Its handler has a pooled-connection lifetime (registration) and the factory's request logging is
/// removed, so no header ever reaches a log; the secret lives in the <c>Authorization</c> header of each request only,
/// never in <see cref="HttpClient.DefaultRequestHeaders"/>.
/// </summary>
public sealed class BotAccountRenewalApiClient(HttpClient httpClient, IOptions<BotAccountRenewerOptions> options) : IBotAccountRenewalApiClient
{
    internal const string TickPath = "api/internal/bot-account/renewal/tick";
    internal const string RunsPath = "api/internal/bot-account/renewal/runs/";

    // The API's limit for the field; the informational version may carry a commit hash.
    private const int MaxVersionLength = 64;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    };

    private static readonly string RenewerVersion = ReadVersion();

    public async Task<BotAccountApiTick> TickAsync(string sessionState, DateTime? sessionExpiresAtUtc, CancellationToken cancellationToken = default)
    {
        var body = new TickBody(sessionState, ToUtc(sessionExpiresAtUtc), RenewerVersion);
        using var response = await SendAsync(TickPath, body, cancellationToken);
        if (response is null)
        {
            return new BotAccountApiTick(BotAccountApiAnswer.Unavailable);
        }

        var answer = Classify(response.StatusCode);
        if (response.StatusCode != HttpStatusCode.OK)
        {
            return new BotAccountApiTick(answer == BotAccountApiAnswer.Run ? BotAccountApiAnswer.Unavailable : answer);
        }

        try
        {
            var run = await response.Content.ReadFromJsonAsync<RunBody>(Json, cancellationToken);
            return run is { RunId: { } runId, BotSevenTvUserId: { Length: > 0 } botId } && runId != Guid.Empty
                ? new BotAccountApiTick(BotAccountApiAnswer.Run, runId, botId)
                : new BotAccountApiTick(BotAccountApiAnswer.Unavailable);
        }
        catch (Exception ex) when (ex is JsonException or HttpRequestException or NotSupportedException)
        {
            return new BotAccountApiTick(BotAccountApiAnswer.Unavailable);
        }
    }

    public async Task<BotAccountApiAnswer> ReportRunAsync(
        Guid runId, string? token, string? errorCode, string sessionState, DateTime? sessionExpiresAtUtc,
        CancellationToken cancellationToken = default)
    {
        var body = new ResultBody(token, errorCode, sessionState, ToUtc(sessionExpiresAtUtc));
        using var response = await SendAsync(RunsPath + runId.ToString("D", CultureInfo.InvariantCulture), body, cancellationToken);
        return response is null ? BotAccountApiAnswer.Unavailable : Classify(response.StatusCode);
    }

    // Null when no answer came (network, DNS, TLS, the client's time limit); a caller's own cancellation propagates.
    private async Task<HttpResponseMessage?> SendAsync<T>(string path, T body, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, path)
        {
            Content = JsonContent.Create(body, options: Json),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", options.Value.Secret);
        try
        {
            return await httpClient.SendAsync(request, cancellationToken);
        }
        catch (HttpRequestException)
        {
            return null;
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return null;
        }
    }

    internal static BotAccountApiAnswer Classify(HttpStatusCode status) => status switch
    {
        HttpStatusCode.NoContent => BotAccountApiAnswer.NoContent,
        HttpStatusCode.OK => BotAccountApiAnswer.Run,
        HttpStatusCode.NotFound => BotAccountApiAnswer.NotFound,
        HttpStatusCode.Unauthorized => BotAccountApiAnswer.Unauthorized,
        HttpStatusCode.Conflict => BotAccountApiAnswer.Conflict,
        HttpStatusCode.BadRequest => BotAccountApiAnswer.Rejected,
        _ => BotAccountApiAnswer.Unavailable,
    };

    private static DateTime? ToUtc(DateTime? instant) =>
        instant is { } value ? DateTime.SpecifyKind(value, DateTimeKind.Utc) : null;

    private static string ReadVersion()
    {
        var version = typeof(BotAccountRenewalApiClient).Assembly
            .GetCustomAttributes(typeof(System.Reflection.AssemblyInformationalVersionAttribute), false)
            .OfType<System.Reflection.AssemblyInformationalVersionAttribute>()
            .FirstOrDefault()?.InformationalVersion ?? "unknown";
        return version.Length <= MaxVersionLength ? version : version[..MaxVersionLength];
    }

    private sealed record TickBody(string SessionState, DateTime? SessionExpiresAtUtc, string RenewerVersion);

    private sealed record RunBody(Guid? RunId, string? BotSevenTvUserId);

    // A class, so no generated ToString prints the token.
    private sealed class ResultBody(string? token, string? errorCode, string sessionState, DateTime? sessionExpiresAtUtc)
    {
        public string? Token { get; } = token;

        public string? ErrorCode { get; } = errorCode;

        public string SessionState { get; } = sessionState;

        public DateTime? SessionExpiresAtUtc { get; } = sessionExpiresAtUtc;

        public override string ToString() => nameof(ResultBody);
    }
}
