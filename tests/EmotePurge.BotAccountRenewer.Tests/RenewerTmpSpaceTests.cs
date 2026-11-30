using Xunit;

namespace EmotePurge.BotAccountRenewer.Tests;

public class RenewerTmpSpaceTests
{
    [Theory]
    [InlineData(128L * 1024 * 1024, false)]
    [InlineData(256L * 1024 * 1024 - 1, false)]
    [InlineData(256L * 1024 * 1024, true)]
    [InlineData(512L * 1024 * 1024, true)]
    public void IsSufficient_StartsAt256MiB(long bytes, bool expected)
    {
        Assert.Equal(expected, RenewerTmpSpace.IsSufficient(bytes));
    }
}
