using Xunit;

namespace EmotePurge.Worker.Tests;

// Pure and clock-free — elapsed spans are passed in. The central case is the one the old
// chat-based staleness got wrong: a healthy connection whose channels are all silent (every
// broadcaster offline overnight) must never be forced to reconnect as long as Twitch's server
// PING keeps arriving.
public class TwitchWatchdogPolicyTests
{
    private static readonly TimeSpan PastStale = TwitchWatchdogPolicy.FrameStaleThreshold + TimeSpan.FromSeconds(1);

    [Fact]
    public void Decide_ConnectedWithRecentFrame_DoesNothing_EvenAfterHoursWithoutChat()
    {
        // Frames fresh — chat silence is irrelevant to the policy, which never even sees a chat
        // timestamp.
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: true,
            sinceOpenAttempt: TimeSpan.FromHours(9),
            sinceLastFrame: TimeSpan.FromSeconds(20),
            sinceLastProbe: null,
            sinceLastForcedReconnect: null);

        Assert.Equal(WatchdogAction.None, decision.Action);
    }

    [Fact]
    public void Decide_ConnectedWithStaleFrames_ForcesReconnect()
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: true,
            sinceOpenAttempt: TimeSpan.FromHours(1),
            sinceLastFrame: PastStale,
            sinceLastProbe: null,
            sinceLastForcedReconnect: null);

        Assert.Equal(WatchdogAction.ForceReconnect, decision.Action);
        Assert.NotNull(decision.Reason);
    }

    [Fact]
    public void Decide_ConnectedFrameExactlyAtThreshold_ForcesReconnect()
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: true,
            sinceOpenAttempt: TimeSpan.FromHours(1),
            sinceLastFrame: TwitchWatchdogPolicy.FrameStaleThreshold,
            sinceLastProbe: null,
            sinceLastForcedReconnect: null);

        Assert.Equal(WatchdogAction.ForceReconnect, decision.Action);
    }

    [Fact]
    public void Decide_ConnectedStaleButInCooldown_DoesNotRebuild()
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: true,
            sinceOpenAttempt: TimeSpan.FromHours(1),
            sinceLastFrame: PastStale,
            sinceLastProbe: null,
            sinceLastForcedReconnect: TwitchWatchdogPolicy.FrameStaleThreshold - TimeSpan.FromSeconds(1));

        Assert.NotEqual(WatchdogAction.ForceReconnect, decision.Action);
    }

    [Fact]
    public void Decide_ConnectedStalePastCooldown_ForcesReconnectAgain()
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: true,
            sinceOpenAttempt: TimeSpan.FromHours(1),
            sinceLastFrame: PastStale,
            sinceLastProbe: null,
            sinceLastForcedReconnect: TwitchWatchdogPolicy.FrameStaleThreshold + TimeSpan.FromSeconds(1));

        Assert.Equal(WatchdogAction.ForceReconnect, decision.Action);
    }

    [Fact]
    public void Decide_ConnectedWithoutAnyFrame_FallsBackToOpenAttempt()
    {
        // A connect that never completed the IRC handshake produces no frames — the open-attempt
        // fallback is what keeps that from being permanently undetectable.
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: true,
            sinceOpenAttempt: PastStale,
            sinceLastFrame: null,
            sinceLastProbe: null,
            sinceLastForcedReconnect: null);

        Assert.Equal(WatchdogAction.ForceReconnect, decision.Action);
    }

    [Fact]
    public void Decide_ConnectedWithNoReferenceAtAll_DoesNothing()
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: true,
            sinceOpenAttempt: null,
            sinceLastFrame: null,
            sinceLastProbe: null,
            sinceLastForcedReconnect: null);

        Assert.Equal(WatchdogAction.None, decision.Action);
    }

    [Fact]
    public void Decide_DisconnectedBeforeFirstConnectAttempt_DoesNothing()
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: false,
            sinceOpenAttempt: null,
            sinceLastFrame: null,
            sinceLastProbe: null,
            sinceLastForcedReconnect: null);

        Assert.Equal(WatchdogAction.None, decision.Action);
    }

    [Fact]
    public void Decide_Disconnected_ForcesReconnectWithoutStaleThreshold()
    {
        // Fresh frames don't shield a client that says it is down — the silence threshold exists
        // only to avoid mistaking a quiet connection for a dead one, and there is no such ambiguity
        // here.
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: false,
            sinceOpenAttempt: TimeSpan.FromMinutes(3),
            sinceLastFrame: TimeSpan.FromSeconds(10),
            sinceLastProbe: null,
            sinceLastForcedReconnect: null);

        Assert.Equal(WatchdogAction.ForceReconnect, decision.Action);
    }

    [Fact]
    public void Decide_DisconnectedInCooldown_DoesNothing()
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: false,
            sinceOpenAttempt: TimeSpan.FromMinutes(3),
            sinceLastFrame: null,
            sinceLastProbe: null,
            sinceLastForcedReconnect: TwitchWatchdogPolicy.DisconnectedCooldown - TimeSpan.FromSeconds(1));

        Assert.Equal(WatchdogAction.None, decision.Action);
    }

    [Fact]
    public void Decide_DisconnectedWhileTheBootConnectIsStillRunning_DoesNothing()
    {
        // The tick is shorter than a slow connect may take; an attempt in flight is not a loss.
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: false,
            sinceOpenAttempt: TimeSpan.FromSeconds(30),
            sinceLastFrame: null,
            sinceLastProbe: null,
            sinceLastForcedReconnect: null);

        Assert.Equal(WatchdogAction.None, decision.Action);
    }

    [Theory]
    [InlineData(0, null, WatchdogAction.None)]
    [InlineData(59, null, WatchdogAction.None)]
    [InlineData(60, null, WatchdogAction.Probe)]
    [InlineData(75, 15, WatchdogAction.None)]
    [InlineData(90, 30, WatchdogAction.Probe)]
    [InlineData(119, 29, WatchdogAction.None)]
    [InlineData(120, 30, WatchdogAction.ForceReconnect)]
    public void Decide_ConnectedIdle_ProbesBeforeItGivesUp(
        int idleSeconds, int? secondsSinceProbe, WatchdogAction expected)
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: true,
            sinceOpenAttempt: TimeSpan.FromHours(1),
            sinceLastFrame: TimeSpan.FromSeconds(idleSeconds),
            sinceLastProbe: secondsSinceProbe is { } seconds ? TimeSpan.FromSeconds(seconds) : null,
            sinceLastForcedReconnect: null);

        Assert.Equal(expected, decision.Action);
    }

    [Fact]
    public void Decide_Disconnected_NeverProbes()
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: false,
            sinceOpenAttempt: TimeSpan.FromHours(1),
            sinceLastFrame: TimeSpan.FromSeconds(70),
            sinceLastProbe: null,
            sinceLastForcedReconnect: TimeSpan.FromSeconds(1));

        Assert.Equal(WatchdogAction.None, decision.Action);
    }

    // The loop's view of an edge server that completes the handshake and then stays silent for good:
    // ticks every 15 s, each rebuild stamps one frame. Forced rebuilds stay at least the threshold
    // apart, and each silent connection is probed before it is given up.
    [Fact]
    public void Decide_AlwaysSilentServer_DoesNotRebuildInATightLoop()
    {
        var tick = TimeSpan.FromSeconds(15);
        var rebuilds = new List<TimeSpan>();
        var probes = 0;
        var lastFrame = TimeSpan.Zero;
        TimeSpan? lastProbe = null;
        TimeSpan? lastForced = null;

        for (var now = tick; now <= TimeSpan.FromHours(1); now += tick)
        {
            var decision = TwitchWatchdogPolicy.Decide(
                isConnected: true,
                sinceOpenAttempt: now - lastFrame,
                sinceLastFrame: now - lastFrame,
                sinceLastProbe: now - lastProbe,
                sinceLastForcedReconnect: now - lastForced);

            if (decision.Action == WatchdogAction.Probe)
            {
                probes++;
                lastProbe = now;
            }
            else if (decision.Action == WatchdogAction.ForceReconnect)
            {
                rebuilds.Add(now);
                lastForced = now;
                lastFrame = now;
            }
        }

        Assert.Equal(30, rebuilds.Count);
        Assert.All(rebuilds.Zip(rebuilds.Skip(1)), pair =>
            Assert.True(pair.Second - pair.First >= TwitchWatchdogPolicy.FrameStaleThreshold));
        Assert.Equal(2 * rebuilds.Count, probes);
    }
}
