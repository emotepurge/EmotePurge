using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// The renewer's one read at 7TV (spec 18.4, "Prüfung am Erneuerer"): <c>users.me</c> with the new token must name the
/// bot id of the run. Read-only; the token goes into the <c>Authorization</c> header of this one request.
/// </summary>
public interface ISevenTvUsersMeClient
{
    Task<SevenTvUsersMeResult> ReadMeAsync(string token, CancellationToken cancellationToken = default);
}

public enum SevenTvUsersMeOutcome
{
    /// <summary>7TV named an account (<see cref="SevenTvUsersMeResult.UserId"/>).</summary>
    Ok,

    /// <summary>7TV refused the token (401, 403, or <c>me</c> empty): the token opens no session.</summary>
    Refused,

    /// <summary>No usable answer (network, timeout, 5xx, 429, an unexpected body).</summary>
    Unavailable,
}

public sealed record SevenTvUsersMeResult(SevenTvUsersMeOutcome Outcome, string? UserId = null);

/// <summary>
/// The typed client against <c>https://7tv.io/v4/gql</c>; the query is the one probe T0 ran (P1, as
/// <c>SevenTvWriteClient.VerifyQuery</c>). No body or token in any log: the factory's logging is removed at registration.
/// </summary>
public sealed class SevenTvUsersMeClient(HttpClient httpClient) : ISevenTvUsersMeClient
{
    internal const string GqlAddress = "https://7tv.io/v4/gql";
    internal const string Query = "query { users { me { id } } }";

    public async Task<SevenTvUsersMeResult> ReadMeAsync(string token, CancellationToken cancellationToken = default)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, GqlAddress)
        {
            Content = JsonContent.Create(new { query = Query }),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        try
        {
            using var response = await httpClient.SendAsync(request, cancellationToken);
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            {
                return new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Refused);
            }

            if (!response.IsSuccessStatusCode)
            {
                return new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Unavailable);
            }

            await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
            using var document = await JsonDocument.ParseAsync(stream, cancellationToken: cancellationToken);
            return Read(document.RootElement);
        }
        catch (HttpRequestException)
        {
            return new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Unavailable);
        }
        catch (JsonException)
        {
            return new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Unavailable);
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Unavailable);
        }
    }

    // data.users.me.id, or a refusal when 7TV answers without an account (an anonymous me is null); errors without data
    // are unavailable rather than refused, since nothing is known about the token then.
    internal static SevenTvUsersMeResult Read(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Object
            || !data.TryGetProperty("users", out var users) || users.ValueKind != JsonValueKind.Object
            || !users.TryGetProperty("me", out var me))
        {
            return new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Unavailable);
        }

        if (me.ValueKind == JsonValueKind.Null)
        {
            return new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Refused);
        }

        return me.ValueKind == JsonValueKind.Object && me.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String
            && id.GetString() is { Length: > 0 } userId
            ? new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Ok, userId)
            : new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Unavailable);
    }
}
