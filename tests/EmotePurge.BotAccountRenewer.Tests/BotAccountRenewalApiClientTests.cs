using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Xunit;

namespace EmotePurge.BotAccountRenewer.Tests;

// The renewer's half of the machine route contract of T16 (routes, field names, bearer, status codes), and the users.me
// read. Against a recording handler, no network.
public class BotAccountRenewalApiClientTests
{
    private const string Secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

    [Fact]
    public async Task Tick_PostsSessionStateExpiryAndVersion_WithTheBearer()
    {
        var handler = new RecordingHandler(HttpStatusCode.NoContent);

        var result = await Client(handler).TickAsync("valid", new DateTime(2027, 5, 23, 15, 48, 1, DateTimeKind.Utc));

        Assert.Equal(BotAccountApiAnswer.NoContent, result.Answer);
        var request = Assert.Single(handler.Requests);
        Assert.Equal(HttpMethod.Post, request.Method);
        Assert.Equal("https://api.example/api/internal/bot-account/renewal/tick", request.Uri);
        Assert.Equal($"Bearer {Secret}", request.Authorization);
        using var body = JsonDocument.Parse(request.Body);
        Assert.Equal("valid", body.RootElement.GetProperty("sessionState").GetString());
        Assert.Equal(new DateTime(2027, 5, 23, 15, 48, 1, DateTimeKind.Utc), body.RootElement.GetProperty("sessionExpiresAtUtc").GetDateTime().ToUniversalTime());
        Assert.True(body.RootElement.GetProperty("renewerVersion").GetString()!.Length is > 0 and <= 64);
    }

    [Fact]
    public async Task Tick_WithoutExpiry_SendsNull()
    {
        var handler = new RecordingHandler(HttpStatusCode.NoContent);

        await Client(handler).TickAsync("malformed", null);

        using var body = JsonDocument.Parse(handler.Requests.Single().Body);
        Assert.Equal(JsonValueKind.Null, body.RootElement.GetProperty("sessionExpiresAtUtc").ValueKind);
    }

    [Fact]
    public async Task Tick_200_IsARun_WithRunIdAndBotId()
    {
        var runId = Guid.NewGuid();
        var handler = new RecordingHandler(HttpStatusCode.OK, $$"""{"runId":"{{runId}}","botSevenTvUserId":"01BOT"}""");

        var result = await Client(handler).TickAsync("valid", null);

        Assert.Equal(new BotAccountApiTick(BotAccountApiAnswer.Run, runId, "01BOT"), result);
    }

    [Theory]
    [InlineData("""{"runId":null,"botSevenTvUserId":"01BOT"}""")]
    [InlineData("""{"runId":"00000000-0000-0000-0000-000000000000","botSevenTvUserId":"01BOT"}""")]
    [InlineData("""{"runId":"0f8e3d4c-0000-4000-8000-000000000001","botSevenTvUserId":""}""")]
    [InlineData("not json")]
    public async Task Tick_200_WithAnUnusableBody_IsUnavailable(string json)
    {
        var result = await Client(new RecordingHandler(HttpStatusCode.OK, json)).TickAsync("valid", null);

        Assert.Equal(BotAccountApiAnswer.Unavailable, result.Answer);
        Assert.Null(result.RunId);
    }

    [Theory]
    [InlineData(HttpStatusCode.NotFound, BotAccountApiAnswer.NotFound)]
    [InlineData(HttpStatusCode.Unauthorized, BotAccountApiAnswer.Unauthorized)]
    [InlineData(HttpStatusCode.BadRequest, BotAccountApiAnswer.Rejected)]
    [InlineData(HttpStatusCode.TooManyRequests, BotAccountApiAnswer.Unavailable)]
    [InlineData(HttpStatusCode.BadGateway, BotAccountApiAnswer.Unavailable)]
    public async Task Tick_OtherStatuses(HttpStatusCode status, BotAccountApiAnswer expected)
    {
        Assert.Equal(expected, (await Client(new RecordingHandler(status)).TickAsync("valid", null)).Answer);
    }

    [Fact]
    public async Task NoAnswer_IsUnavailable()
    {
        var handler = new RecordingHandler(HttpStatusCode.OK) { Throw = new HttpRequestException("connection refused") };

        Assert.Equal(BotAccountApiAnswer.Unavailable, (await Client(handler).TickAsync("valid", null)).Answer);
        Assert.Equal(BotAccountApiAnswer.Unavailable, await Client(handler).ReportRunAsync(Guid.NewGuid(), null, "unavailable", "valid", null));
    }

    [Fact]
    public async Task Report_WithAToken_SendsTokenAndNullCode_SeparateFromTheSession()
    {
        var runId = Guid.Parse("0f8e3d4c-0000-4000-8000-000000000001");
        var handler = new RecordingHandler(HttpStatusCode.NoContent);

        var answer = await Client(handler).ReportRunAsync(runId, "jwt-placeholder", null, "lost", null);

        Assert.Equal(BotAccountApiAnswer.NoContent, answer);
        var request = Assert.Single(handler.Requests);
        Assert.Equal($"https://api.example/api/internal/bot-account/renewal/runs/{runId}", request.Uri);
        using var body = JsonDocument.Parse(request.Body);
        Assert.Equal("jwt-placeholder", body.RootElement.GetProperty("token").GetString());
        Assert.Equal(JsonValueKind.Null, body.RootElement.GetProperty("errorCode").ValueKind);
        Assert.Equal("lost", body.RootElement.GetProperty("sessionState").GetString());
    }

    [Fact]
    public async Task Report_WithACode_SendsNullToken()
    {
        var handler = new RecordingHandler(HttpStatusCode.Conflict);

        var answer = await Client(handler).ReportRunAsync(Guid.NewGuid(), null, "twitch_login_required", "valid", DateTime.UtcNow);

        Assert.Equal(BotAccountApiAnswer.Conflict, answer);
        using var body = JsonDocument.Parse(handler.Requests.Single().Body);
        Assert.Equal(JsonValueKind.Null, body.RootElement.GetProperty("token").ValueKind);
        Assert.Equal("twitch_login_required", body.RootElement.GetProperty("errorCode").GetString());
    }

    [Theory]
    [InlineData("""{"data":{"users":{"me":{"id":"01BOT"}}}}""", SevenTvUsersMeOutcome.Ok, "01BOT")]
    [InlineData("""{"data":{"users":{"me":null}}}""", SevenTvUsersMeOutcome.Refused, null)]
    [InlineData("""{"errors":[{"message":"x"}]}""", SevenTvUsersMeOutcome.Unavailable, null)]
    [InlineData("""{"data":{"users":{"me":{"id":42}}}}""", SevenTvUsersMeOutcome.Unavailable, null)]
    public void UsersMe_ReadsTheAnswer(string json, SevenTvUsersMeOutcome outcome, string? id)
    {
        using var document = JsonDocument.Parse(json);

        Assert.Equal(new SevenTvUsersMeResult(outcome, id), SevenTvUsersMeClient.Read(document.RootElement));
    }

    [Theory]
    [InlineData(HttpStatusCode.Unauthorized, SevenTvUsersMeOutcome.Refused)]
    [InlineData(HttpStatusCode.Forbidden, SevenTvUsersMeOutcome.Refused)]
    [InlineData(HttpStatusCode.InternalServerError, SevenTvUsersMeOutcome.Unavailable)]
    public async Task UsersMe_Statuses(HttpStatusCode status, SevenTvUsersMeOutcome outcome)
    {
        var handler = new RecordingHandler(status);
        using var http = new HttpClient(handler);

        var result = await new SevenTvUsersMeClient(http).ReadMeAsync("jwt-placeholder");

        Assert.Equal(outcome, result.Outcome);
        var request = Assert.Single(handler.Requests);
        Assert.Equal(SevenTvUsersMeClient.GqlAddress, request.Uri);
        Assert.Equal("Bearer jwt-placeholder", request.Authorization);
        Assert.Contains("users { me { id } }", request.Body, StringComparison.Ordinal);
    }

    [Fact]
    public async Task UsersMe_Ok()
    {
        using var http = new HttpClient(new RecordingHandler(HttpStatusCode.OK, """{"data":{"users":{"me":{"id":"01BOT"}}}}"""));

        Assert.Equal(new SevenTvUsersMeResult(SevenTvUsersMeOutcome.Ok, "01BOT"), await new SevenTvUsersMeClient(http).ReadMeAsync("t"));
    }

    private static BotAccountRenewalApiClient Client(RecordingHandler handler) => new(
        new HttpClient(handler) { BaseAddress = new Uri("https://api.example/") },
        Options.Create(new BotAccountRenewerOptions { Secret = Secret }));

    private sealed record RecordedRequest(HttpMethod Method, string Uri, string? Authorization, string Body);

    private sealed class RecordingHandler(HttpStatusCode status, string? body = null) : HttpMessageHandler
    {
        public List<RecordedRequest> Requests { get; } = [];

        public Exception? Throw { get; init; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Requests.Add(new RecordedRequest(
                request.Method,
                request.RequestUri!.AbsoluteUri,
                request.Headers.Authorization?.ToString(),
                request.Content is null ? string.Empty : await request.Content.ReadAsStringAsync(cancellationToken)));
            if (Throw is not null)
            {
                throw Throw;
            }

            return new HttpResponseMessage(status)
            {
                Content = body is null ? null : new StringContent(body, Encoding.UTF8, "application/json"),
            };
        }
    }
}
