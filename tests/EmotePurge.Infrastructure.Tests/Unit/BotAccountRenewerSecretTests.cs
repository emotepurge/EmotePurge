using System.Security.Cryptography;
using System.Text;
using EmotePurge.Core.Services;
using Xunit;

namespace EmotePurge.Infrastructure.Tests.Unit;

// The renewer's machine secret (#487 T16, spec 18.5): 32 bytes as unpadded base64url, stored as a SHA-256, compared in
// constant time.
public class BotAccountRenewerSecretTests
{
    [Fact]
    public void IsWellFormed_32RandomBytes_AsUnpaddedBase64Url()
    {
        for (var i = 0; i < 50; i++)
        {
            Assert.True(BotAccountRenewerSecret.IsWellFormed(NewSecret()));
        }
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("short")]
    // 44 characters (padded standard base64 of 32 bytes).
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")]
    // 43 characters with a character outside base64url.
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA+")]
    // 43 characters whose last one carries non-zero padding bits: a second spelling of some secret.
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB")]
    public void IsWellFormed_RejectsEverythingElse(string? secret)
    {
        Assert.False(BotAccountRenewerSecret.IsWellFormed(secret));
    }

    [Fact]
    public void IsWellFormed_NeverTrims()
    {
        var secret = NewSecret();

        Assert.False(BotAccountRenewerSecret.IsWellFormed(secret + "\n"));
        Assert.False(BotAccountRenewerSecret.IsWellFormed(" " + secret));
    }

    [Fact]
    public void HashHex_IsTheSha256OfTheText_LowercaseHex()
    {
        var secret = NewSecret();

        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(secret))), BotAccountRenewerSecret.HashHex(secret));
    }

    [Fact]
    public void TheBearerValue_MatchesTheStoredHash_OnlyForTheSameSecret()
    {
        var secret = NewSecret();
        var stored = BotAccountRenewerSecret.HashHex(secret);

        Assert.True(BotAccountRenewerSecret.Matches(BotAccountRenewerSecret.TryHashBearer($"Bearer {secret}"), stored));
        Assert.False(BotAccountRenewerSecret.Matches(BotAccountRenewerSecret.TryHashBearer($"Bearer {NewSecret()}"), stored));
        Assert.False(BotAccountRenewerSecret.Matches(BotAccountRenewerSecret.TryHashBearer($"Bearer {secret}"), null));
        Assert.False(BotAccountRenewerSecret.Matches(BotAccountRenewerSecret.TryHashBearer($"Bearer {secret}"), "not-hex"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("Bearer ")]
    [InlineData("Basic abc")]
    [InlineData("bearer abc")]
    public void TryHashBearer_WithoutABearerValue_IsNull(string? header)
    {
        Assert.Null(BotAccountRenewerSecret.TryHashBearer(header));
    }

    [Fact]
    public void TryHashBearer_AnOversizedValue_IsNotHashed()
    {
        Assert.Null(BotAccountRenewerSecret.TryHashBearer("Bearer " + new string('a', 4 * BotAccountRenewerSecret.Length + 1)));
    }

    internal static string NewSecret() =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
