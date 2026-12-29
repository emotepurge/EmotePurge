namespace EmotePurge.Worker;

public enum WatchdogAction
{
    None,

    /// <summary>The connection is idle: send a liveness PING.</summary>
    Probe,

    /// <summary>The connection is considered dead: rebuild the client.</summary>
    ForceReconnect
}

public readonly record struct WatchdogDecision(WatchdogAction Action, string? Reason = null);

/// <summary>
/// The liveness decision of <see cref="TwitchConnectionWatchdog"/>, separated from the transport
/// and the clock — elapsed time is passed in.
/// <para>
/// The measured signal is received IRC frames, never chat messages: chat silence is normal at night
/// (the reason for the 2026-08-03 change, see DECISIONS). Twitch's own server PING arrives only about
/// every five minutes, though, which made a silently dead socket take a quarter of an hour to notice
/// (#554). The worker therefore asks: after <see cref="ProbeAfterIdle"/> without any frame it sends a
/// PING of its own, at most every <see cref="ProbeInterval"/>; Twitch answers with a PONG, which counts
/// as a frame like any other. A connection is rebuilt only when it has been silent for
/// <see cref="FrameStaleThreshold"/> <em>and</em> a probe on this client has gone unanswered for
/// <see cref="ProbeResponseWindow"/> (<see cref="TwitchProbeLog"/>). Silence alone is no evidence: the first
/// tick after a long rejoin round or a scheduling pause can see minutes of it on a healthy socket we never
/// asked.
/// </para>
/// <para>
/// This policy takes no in-flight-reconnect input: the reconnect loop is its only caller, and that
/// loop only ticks while it is waiting for the next signal — it cannot be mid-reconnect and ticking
/// at the same time. Such an input would only mean something once the tick moves onto its own timer
/// independent of that wait, and it should come back with that change, not ahead of it.
/// </para>
/// </summary>
public static class TwitchWatchdogPolicy
{
    /// <summary>How long no frame may arrive before the first probe goes out.</summary>
    public static readonly TimeSpan ProbeAfterIdle = TimeSpan.FromSeconds(60);

    /// <summary>Minimum distance between two probes on a connection that stays silent.</summary>
    public static readonly TimeSpan ProbeInterval = TimeSpan.FromSeconds(30);

    /// <summary>
    /// How long a probe may go unanswered before it counts against the connection. Twitch's PONG arrives in
    /// well under a second, so one <see cref="ProbeInterval"/> is generous; on the normal path (first probe at
    /// about 60 s idle) it has long passed when <see cref="FrameStaleThreshold"/> is reached, and after a pause
    /// it delays the rebuild by two or three ticks only.
    /// </summary>
    public static readonly TimeSpan ProbeResponseWindow = TimeSpan.FromSeconds(30);

    /// <summary>
    /// Silence after which the connection can be dead: two probes (at about 60 s and 90 s idle) unanswered,
    /// plus margin. It is also the cooldown between two forced rebuilds, so an edge server that completes
    /// the handshake and then goes silent is rebuilt at most about every two minutes.
    /// </summary>
    public static readonly TimeSpan FrameStaleThreshold = TimeSpan.FromSeconds(120);

    /// <summary>
    /// A client that reports itself as disconnected needs no silence threshold at all: there is
    /// nothing to mistake for a quiet connection, and reconnects cannot look abusive to Twitch
    /// while no connection is up. Only a short cooldown, so a hard outage doesn't turn into a
    /// tight loop. The same span is the grace of a connect attempt: a client that is still opening
    /// (the boot connect) is not disconnected yet.
    /// <para>
    /// Since the worker drives its own reconnect (#68) this branch is a backstop that must never
    /// fire: every real loss raises a TwitchLib event that becomes a signal within about a second,
    /// so a tick finding the client disconnected means the event path failed. Its log line is
    /// therefore an error indicator, not a normal step (risk R1).
    /// </para>
    /// </summary>
    public static readonly TimeSpan DisconnectedCooldown = TimeSpan.FromMinutes(1);

    /// <param name="sinceOpenAttempt">
    /// Elapsed since the last connect/reconnect attempt started, or <c>null</c> if none was ever
    /// made — in which case there is nothing to watch over yet.
    /// </param>
    /// <param name="sinceLastFrame">
    /// Elapsed since the last received IRC frame, or <c>null</c> if none has arrived yet. Falls
    /// back to <paramref name="sinceOpenAttempt"/>: a connection that never produced a single
    /// frame must still become stale eventually, or a worker whose connect never completes the
    /// handshake would be permanently undetectable.
    /// </param>
    /// <param name="sinceLastProbe">Elapsed since the last probe was sent, or <c>null</c> if none ever was.</param>
    /// <param name="sinceUnansweredProbe">
    /// Elapsed since the first probe on the current client that no frame has followed, or <c>null</c> if there
    /// is none (<see cref="TwitchProbeLog.FirstUnanswered"/>).
    /// </param>
    /// <param name="sinceLastForcedReconnect">
    /// Elapsed since the watchdog last forced a reconnect, or <c>null</c> if it never has. The
    /// cooldown against re-triggering every tick while a forced reconnect has not (yet) produced
    /// frames — the 2026-07-26 reconnect storm, kept from the previous design.
    /// </param>
    public static WatchdogDecision Decide(
        bool isConnected,
        TimeSpan? sinceOpenAttempt,
        TimeSpan? sinceLastFrame,
        TimeSpan? sinceLastProbe,
        TimeSpan? sinceUnansweredProbe,
        TimeSpan? sinceLastForcedReconnect)
    {
        if (!isConnected)
        {
            if (sinceOpenAttempt is null
                || sinceOpenAttempt < DisconnectedCooldown
                || IsInCooldown(sinceLastForcedReconnect, DisconnectedCooldown))
            {
                return new WatchdogDecision(WatchdogAction.None);
            }

            return new WatchdogDecision(WatchdogAction.ForceReconnect, "TwitchClient reports itself as disconnected.");
        }

        var idleFor = sinceLastFrame ?? sinceOpenAttempt;
        if (idleFor is null)
        {
            return new WatchdogDecision(WatchdogAction.None);
        }

        if (idleFor >= FrameStaleThreshold
            && sinceUnansweredProbe >= ProbeResponseWindow
            && !IsInCooldown(sinceLastForcedReconnect, FrameStaleThreshold))
        {
            return new WatchdogDecision(
                WatchdogAction.ForceReconnect,
                $"No IRC frame received for {(int)idleFor.Value.TotalSeconds}s (threshold {(int)FrameStaleThreshold.TotalSeconds}s), liveness probes unanswered.");
        }

        return idleFor >= ProbeAfterIdle && !IsInCooldown(sinceLastProbe, ProbeInterval)
            ? new WatchdogDecision(WatchdogAction.Probe)
            : new WatchdogDecision(WatchdogAction.None);
    }

    private static bool IsInCooldown(TimeSpan? sinceLast, TimeSpan cooldown) =>
        sinceLast is { } elapsed && elapsed < cooldown;
}
