using Xunit;

namespace EmotePurge.BotAccountRenewer.Tests;

// The secret leaves the process environment under every spelling the configuration reads (spec 18.6).
public sealed class BotAccountRenewerSecretEnvironmentTests
{
    [Theory]
    [InlineData("BotAccountRenewer__Secret", true)]
    [InlineData("BOTACCOUNTRENEWER__SECRET", true)]
    [InlineData("botaccountrenewer__secret", true)]
    [InlineData("BotAccountRenewer:Secret", true)]
    [InlineData("botAccountRenewer:SECRET", true)]
    [InlineData("BotAccountRenewer__SecretFile", false)]
    [InlineData("BotAccountRenewer__Enabled", false)]
    [InlineData("BOT_ACCOUNT_RENEWER_SECRET", false)]
    public void IsSecretVariable_MatchesTheKeyInEverySpellingButNotSecretFile(string name, bool expected) =>
        Assert.Equal(expected, BotAccountRenewerSecretEnvironment.IsSecretVariable(name));

    [Fact]
    public void RemoveFromProcess_RemovesEverySpelling_AndKeepsTheOthers()
    {
        const string KeepName = "BotAccountRenewer__SecretFile";
        var names = new[] { "BotAccountRenewer__Secret", "BOTACCOUNTRENEWER__SECRET", "BotAccountRenewer:Secret" };
        try
        {
            foreach (var name in names)
            {
                Environment.SetEnvironmentVariable(name, "value");
            }

            Environment.SetEnvironmentVariable(KeepName, "/run/secrets/x");

            var removed = BotAccountRenewerSecretEnvironment.RemoveFromProcess();

            foreach (var name in names)
            {
                Assert.Null(Environment.GetEnvironmentVariable(name));
                Assert.Contains(name, removed);
            }

            Assert.Equal("/run/secrets/x", Environment.GetEnvironmentVariable(KeepName));
        }
        finally
        {
            foreach (var name in names.Append(KeepName))
            {
                Environment.SetEnvironmentVariable(name, null);
            }
        }
    }
}
