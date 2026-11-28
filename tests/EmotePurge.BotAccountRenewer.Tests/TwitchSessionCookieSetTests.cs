using System.Text;
using EmotePurge.Core.Services;
using Xunit;
using static EmotePurge.BotAccountRenewer.Tests.SessionCookieFixtures;

namespace EmotePurge.BotAccountRenewer.Tests;

// The one form check of the session file (Core, spec 18.2, G0b: the required cookie is `persistent`), the helper's export
// through the same check (AK121) and the write-back rules (spec 18.2, 18.4, AK113).
public class TwitchSessionCookieSetTests
{
    [Fact]
    public void ValidFile_IsValid_WithTheConservativeExpiry()
    {
        var result = TwitchSessionCookieSet.Parse(ValidFile(), Now);

        Assert.Equal(TwitchSessionFileState.Valid, result.State);
        Assert.Equal(PersistentExpiry, result.File!.SessionExpiresAtUtc);
        Assert.Equal("persistent", Assert.Single(result.File.Cookies).Name);
    }

    [Fact]
    public void PlainList_IsRead_AndNormalisedToTheRequiredCookie()
    {
        var result = TwitchSessionCookieSet.Parse(PlainList(Persistent(), Other("auth-token"), Other("unique_id", "www.twitch.tv")), Now);

        Assert.Equal(TwitchSessionFileState.Valid, result.State);
        var cookie = Assert.Single(result.File!.Cookies);
        Assert.Equal(("persistent", ".twitch.tv", "/", true, true, "Lax"), (cookie.Name, cookie.Domain, cookie.Path, cookie.HttpOnly, cookie.Secure, cookie.SameSite));
        Assert.Equal(PersistentExpiry, result.File.SessionExpiresAtUtc);
    }

    [Fact]
    public void EarlierReportedExpiry_InTheFile_Wins()
    {
        var reported = PersistentExpiry.AddDays(-10);

        Assert.Equal(reported, TwitchSessionCookieSet.Parse(ValidFile(reported: reported), Now).File!.SessionExpiresAtUtc);
    }

    [Fact]
    public void TooLarge_IsMalformed()
    {
        var bytes = Encoding.UTF8.GetBytes(new string(' ', TwitchSessionCookieSet.MaxFileBytes) + "[]");

        Assert.Equal(TwitchSessionFileProblem.TooLarge, TwitchSessionCookieSet.Parse(bytes, Now).Problem);
    }

    public static TheoryData<string, byte[], TwitchSessionFileProblem> MalformedFiles => new()
    {
        { "not json", Encoding.UTF8.GetBytes("{nope"), TwitchSessionFileProblem.NotJson },
        { "a string", Encoding.UTF8.GetBytes("\"x\""), TwitchSessionFileProblem.InvalidShape },
        { "wrong format", Encoding.UTF8.GetBytes("""{"format":2,"cookies":[]}"""), TwitchSessionFileProblem.InvalidShape },
        { "no cookies", Encoding.UTF8.GetBytes("""{"format":1}"""), TwitchSessionFileProblem.InvalidShape },
        { "attribute missing", Encoding.UTF8.GetBytes("""[{"name":"persistent","value":"v","domain":".twitch.tv","path":"/","expires":1}]"""), TwitchSessionFileProblem.InvalidCookie },
        { "bad sameSite", PlainList(Persistent(sameSite: "Sometimes")), TwitchSessionFileProblem.InvalidCookie },
        { "foreign domain", PlainList(Persistent(), Other("x", ".7tv.app")), TwitchSessionFileProblem.ForeignDomain },
        { "lookalike domain", PlainList(Persistent(), Other("x", "nottwitch.tv")), TwitchSessionFileProblem.ForeignDomain },
        { "required on a subdomain", PlainList(Persistent(domain: "www.twitch.tv")), TwitchSessionFileProblem.ForeignDomain },
        { "required missing", PlainList(Other("auth-token")), TwitchSessionFileProblem.RequiredMissing },
        { "required twice", PlainList(Persistent(), Persistent(value: "second")), TwitchSessionFileProblem.RequiredDuplicate },
        { "required empty", PlainList(Persistent(value: "")), TwitchSessionFileProblem.RequiredEmpty },
        { "required expired", PlainList(Persistent(expires: Now.AddSeconds(-1))), TwitchSessionFileProblem.RequiredExpired },
        { "required a session cookie", Encoding.UTF8.GetBytes("""[{"name":"persistent","value":"v","domain":".twitch.tv","path":"/","expires":-1,"httpOnly":true,"secure":true,"sameSite":"Lax"}]"""), TwitchSessionFileProblem.RequiredExpired },
    };

    [Theory]
    [MemberData(nameof(MalformedFiles))]
    public void MalformedFiles_AreMalformed_WithTheirReason(string because, byte[] content, TwitchSessionFileProblem problem)
    {
        var result = TwitchSessionCookieSet.Parse(content, Now);

        Assert.True(result.State == TwitchSessionFileState.Malformed, because);
        Assert.Equal(problem, result.Problem);
        Assert.Null(result.File);
    }

    [Fact]
    public void LostMark_ReadsAsLost()
    {
        var bytes = TwitchSessionCookieSet.Serialize(new TwitchSessionFile([], null, Now));

        Assert.Equal(TwitchSessionFileState.Lost, TwitchSessionCookieSet.Parse(bytes, Now).State);
    }

    [Fact]
    public void Serialize_KeepsEveryAttribute_AndRoundTrips()
    {
        var cookie = Persistent(sameSite: "Strict");
        var parsed = TwitchSessionCookieSet.Parse(TwitchSessionCookieSet.Serialize(new TwitchSessionFile([cookie], PersistentExpiry, null)), Now).File!;

        var back = Assert.Single(parsed.Cookies);
        Assert.Equal(
            (cookie.Name, cookie.Value, cookie.Domain, cookie.Path, cookie.Expires, cookie.HttpOnly, cookie.Secure, cookie.SameSite),
            (back.Name, back.Value, back.Domain, back.Path, back.Expires, back.HttpOnly, back.Secure, back.SameSite));
    }

    [Fact]
    public void Cookie_ToString_NeverPrintsTheValue()
    {
        Assert.DoesNotContain(PersistentValue, Persistent().ToString(), StringComparison.Ordinal);
    }

    // Helper (AK121): fixed cookies() lists from a browser holding Twitch and 7TV cookies.
    [Fact]
    public void Export_KeepsOnlyTheRequiredCookie_WithItsAttributes_AndNoJwt()
    {
        var jwt = Jwt("bot", Now, TimeSpan.FromDays(30));
        var browser = new[] { Persistent(), Other("auth-token"), Other("api_token", value: jwt), Other("7tv-session", ".7tv.app", jwt) };

        var export = TwitchSessionCookieSet.Export(browser, Now);

        Assert.NotNull(export.Content);
        var text = Encoding.UTF8.GetString(export.Content);
        Assert.DoesNotContain("eyJ", text, StringComparison.Ordinal);
        Assert.DoesNotContain("auth-token", text, StringComparison.Ordinal);
        Assert.Equal(PersistentExpiry, export.SessionExpiresAtUtc);
        var file = TwitchSessionCookieSet.Parse(export.Content, Now);
        Assert.Equal(TwitchSessionFileState.Valid, file.State);
        Assert.True(Assert.Single(file.File!.Cookies).HttpOnly);
    }

    public static TheoryData<string, TwitchSessionCookie[], TwitchSessionFileProblem> FailingExports => new()
    {
        { "foreign domain", [Persistent(domain: ".evil.example")], TwitchSessionFileProblem.ForeignDomain },
        { "missing", [Other("auth-token")], TwitchSessionFileProblem.RequiredMissing },
        { "twice", [Persistent(), Persistent(domain: "www.twitch.tv")], TwitchSessionFileProblem.RequiredDuplicate },
        { "expired", [Persistent(expires: Now.AddMinutes(-1))], TwitchSessionFileProblem.RequiredExpired },
        { "too large", [Persistent(value: new string('a', TwitchSessionCookieSet.MaxFileBytes))], TwitchSessionFileProblem.TooLarge },
    };

    [Theory]
    [MemberData(nameof(FailingExports))]
    public void Export_FailsTheFormCheck_AndYieldsNothing(string because, TwitchSessionCookie[] browser, TwitchSessionFileProblem problem)
    {
        var export = TwitchSessionCookieSet.Export(browser, Now);

        Assert.True(export.Content is null, because);
        Assert.Equal(problem, export.Problem);
    }

    [Fact]
    public void Merge_Unchanged_KeepsTheReportedExpiry()
    {
        var before = Before(PersistentExpiry);

        var merge = TwitchSessionCookieSet.MergeAfterRun(before, [Persistent(), Other("auth-token")], Now);

        Assert.Equal(TwitchSessionFileState.Valid, merge.State);
        Assert.Equal(PersistentExpiry, merge.File.SessionExpiresAtUtc);
        Assert.Equal("persistent", Assert.Single(merge.File.Cookies).Name);
    }

    [Fact]
    public void Merge_Shortened_CountsAtOnce()
    {
        var shorter = PersistentExpiry.AddDays(-30);

        var merge = TwitchSessionCookieSet.MergeAfterRun(Before(PersistentExpiry), [Persistent(expires: shorter)], Now);

        Assert.Equal(shorter, merge.File.SessionExpiresAtUtc);
        Assert.Equal(Unix(shorter), Assert.Single(merge.File.Cookies).Expires);
    }

    [Fact]
    public void Merge_Lengthened_BeforeTheOldExpiry_KeepsTheOldReportedValue_ButTheNewCookie()
    {
        var longer = PersistentExpiry.AddDays(60);

        var merge = TwitchSessionCookieSet.MergeAfterRun(Before(PersistentExpiry), [Persistent(value: "rotated", expires: longer)], Now);

        Assert.Equal(PersistentExpiry, merge.File.SessionExpiresAtUtc);
        var cookie = Assert.Single(merge.File.Cookies);
        Assert.Equal(("rotated", Unix(longer)), (cookie.Value, cookie.Expires));
    }

    [Fact]
    public void Merge_Lengthened_AfterTheOldReportedExpiry_ProvesSliding()
    {
        var reported = Now.AddDays(-1);
        var longer = PersistentExpiry.AddDays(60);

        var merge = TwitchSessionCookieSet.MergeAfterRun(Before(reported), [Persistent(expires: longer)], Now);

        Assert.Equal(longer, merge.File.SessionExpiresAtUtc);
    }

    [Theory]
    [InlineData("deleted")]
    [InlineData("expired")]
    [InlineData("other domain")]
    [InlineData("emptied")]
    public void Merge_RequiredCookieGone_IsLost(string how)
    {
        TwitchSessionCookie[] after = how switch
        {
            "deleted" => [Other("auth-token")],
            "expired" => [Persistent(expires: Now.AddSeconds(-5))],
            "other domain" => [Persistent(domain: "www.twitch.tv")],
            _ => [Persistent(value: "")],
        };

        var merge = TwitchSessionCookieSet.MergeAfterRun(Before(PersistentExpiry), after, Now);

        Assert.Equal(TwitchSessionFileState.Lost, merge.State);
        Assert.Empty(merge.File.Cookies);
        Assert.Null(merge.File.SessionExpiresAtUtc);
        Assert.Equal(TwitchSessionFileState.Lost, TwitchSessionCookieSet.Parse(TwitchSessionCookieSet.Serialize(merge.File), Now).State);
    }

    private static TwitchSessionFile Before(DateTime reported) => new([Persistent()], reported, null);
}
