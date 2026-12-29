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
            sinceUnansweredProbe: null,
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
            sinceUnansweredProbe: TwitchWatchdogPolicy.ProbeResponseWindow,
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
            sinceUnansweredProbe: TwitchWatchdogPolicy.ProbeResponseWindow,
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
            sinceUnansweredProbe: TwitchWatchdogPolicy.ProbeResponseWindow,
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
            sinceUnansweredProbe: TwitchWatchdogPolicy.ProbeResponseWindow,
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
            sinceUnansweredProbe: TwitchWatchdogPolicy.ProbeResponseWindow,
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
            sinceUnansweredProbe: null,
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
            sinceUnansweredProbe: null,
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
            sinceUnansweredProbe: null,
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
            sinceUnansweredProbe: null,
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
            sinceUnansweredProbe: null,
            sinceLastForcedReconnect: null);

        Assert.Equal(WatchdogAction.None, decision.Action);
    }

    // The normal path: first probe at 60 s idle, so the unanswered one is (idle - 60) s old.
    [Theory]
    [InlineData(0, null, null, WatchdogAction.None)]
    [InlineData(59, null, null, WatchdogAction.None)]
    [InlineData(60, null, null, WatchdogAction.Probe)]
    [InlineData(75, 15, 15, WatchdogAction.None)]
    [InlineData(90, 30, 30, WatchdogAction.Probe)]
    [InlineData(119, 29, 59, WatchdogAction.None)]
    [InlineData(120, 30, 60, WatchdogAction.ForceReconnect)]
    public void Decide_ConnectedIdle_ProbesBeforeItGivesUp(
        int idleSeconds, int? secondsSinceProbe, int? secondsUnanswered, WatchdogAction expected)
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: true,
            sinceOpenAttempt: TimeSpan.FromHours(1),
            sinceLastFrame: TimeSpan.FromSeconds(idleSeconds),
            sinceLastProbe: Seconds(secondsSinceProbe),
            sinceUnansweredProbe: Seconds(secondsUnanswered),
            sinceLastForcedReconnect: null);

        Assert.Equal(expected, decision.Action);
    }

    // The first tick after a long rejoin round or a scheduling pause: minutes of silence, but nobody has asked
    // yet. Ask first, give up only if the answer stays away, and do nothing if it arrives.
    [Fact]
    public void Decide_LongSilenceWithoutAProbe_AsksFirst_AndRebuildsOnlyWithoutAnAnswer()
    {
        var log = new TwitchProbeLog();
        var start = new DateTime(2026, 12, 29, 12, 0, 0, DateTimeKind.Utc);
        var firstTick = start.AddSeconds(200);

        Assert.Equal(WatchdogAction.Probe, DecideAt(log, firstTick, lastFrame: start).Action);
        log.RecordProbe(1, firstTick, start);

        Assert.Equal(WatchdogAction.None, DecideAt(log, firstTick.AddSeconds(15), lastFrame: start).Action);
        Assert.Equal(
            WatchdogAction.ForceReconnect,
            DecideAt(log, firstTick + TwitchWatchdogPolicy.ProbeResponseWindow, lastFrame: start).Action);

        var pong = firstTick.AddSeconds(1);
        Assert.Equal(WatchdogAction.None, DecideAt(log, firstTick.AddSeconds(30), lastFrame: pong).Action);
    }

    [Fact]
    public void ProbeLog_KeepsTheFirstUnansweredProbe_UntilAFrameOrAnotherClient()
    {
        var log = new TwitchProbeLog();
        var t0 = new DateTime(2026, 12, 29, 12, 0, 0, DateTimeKind.Utc);

        log.RecordProbe(1, t0, t0.AddSeconds(-60));
        log.RecordProbe(1, t0.AddSeconds(30), t0.AddSeconds(-60));

        Assert.Equal(t0, log.FirstUnanswered(1, t0.AddSeconds(-60)));
        Assert.Equal(t0.AddSeconds(30), log.LastProbeUtc);
        // A probe sent to the replaced client says nothing about its successor.
        Assert.Null(log.FirstUnanswered(2, t0.AddSeconds(-60)));
        // Any later frame answers it, and the next probe starts over.
        Assert.Null(log.FirstUnanswered(1, t0.AddSeconds(31)));
        log.RecordProbe(1, t0.AddSeconds(100), t0.AddSeconds(31));
        Assert.Equal(t0.AddSeconds(100), log.FirstUnanswered(1, t0.AddSeconds(31)));
    }

    [Fact]
    public void Decide_Disconnected_NeverProbes()
    {
        var decision = TwitchWatchdogPolicy.Decide(
            isConnected: false,
            sinceOpenAttempt: TimeSpan.FromHours(1),
            sinceLastFrame: TimeSpan.FromSeconds(70),
            sinceLastProbe: null,
            sinceUnansweredProbe: null,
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
        TimeSpan? unansweredProbe = null;
        TimeSpan? lastForced = null;

        for (var now = tick; now <= TimeSpan.FromHours(1); now += tick)
        {
            var decision = TwitchWatchdogPolicy.Decide(
                isConnected: true,
                sinceOpenAttempt: now - lastFrame,
                sinceLastFrame: now - lastFrame,
                sinceLastProbe: now - lastProbe,
                sinceUnansweredProbe: now - unansweredProbe,
                sinceLastForcedReconnect: now - lastForced);

            if (decision.Action == WatchdogAction.Probe)
            {
                probes++;
                lastProbe = now;
                unansweredProbe ??= now;
            }
            else if (decision.Action == WatchdogAction.ForceReconnect)
            {
                rebuilds.Add(now);
                lastForced = now;
                lastFrame = now;
                unansweredProbe = null;
            }
        }

        Assert.Equal(30, rebuilds.Count);
        Assert.All(rebuilds.Zip(rebuilds.Skip(1)), pair =>
            Assert.True(pair.Second - pair.First >= TwitchWatchdogPolicy.FrameStaleThreshold));
        Assert.Equal(2 * rebuilds.Count, probes);
    }

    private static WatchdogDecision DecideAt(TwitchProbeLog log, DateTime now, DateTime lastFrame) =>
        TwitchWatchdogPolicy.Decide(
            isConnected: true,
            sinceOpenAttempt: TimeSpan.FromHours(1),
            sinceLastFrame: now - lastFrame,
            sinceLastProbe: now - log.LastProbeUtc,
            sinceUnansweredProbe: now - log.FirstUnanswered(1, lastFrame),
            sinceLastForcedReconnect: null);

    private static TimeSpan? Seconds(int? value) => value is { } seconds ? TimeSpan.FromSeconds(seconds) : null;
}
