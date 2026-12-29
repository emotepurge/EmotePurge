namespace EmotePurge.Worker;

/// <summary>
/// What the watchdog remembers about its liveness probes, so that <see cref="TwitchWatchdogPolicy"/> can tell
/// "we asked and got nothing" from mere silence. A probe counts only for the client it was sent on, and any
/// frame received after it answers it. No clock of its own; used by the single watchdog loop only.
/// </summary>
public sealed class TwitchProbeLog
{
    private int _generation;
    private DateTime? _firstUnansweredUtc;

    public DateTime? LastProbeUtc { get; private set; }

    public void RecordProbe(int clientGeneration, DateTime nowUtc, DateTime? lastFrameUtc)
    {
        _firstUnansweredUtc = FirstUnanswered(clientGeneration, lastFrameUtc) ?? nowUtc;
        _generation = clientGeneration;
        LastProbeUtc = nowUtc;
    }

    /// <summary>
    /// When the first still unanswered probe on this client went out, or <c>null</c> if there is none.
    /// </summary>
    public DateTime? FirstUnanswered(int clientGeneration, DateTime? lastFrameUtc) =>
        _generation == clientGeneration && _firstUnansweredUtc is { } sent && !(lastFrameUtc >= sent)
            ? sent
            : null;
}
