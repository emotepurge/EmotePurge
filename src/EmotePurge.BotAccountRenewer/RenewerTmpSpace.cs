namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// The size rule for the renewer's <c>/tmp</c>: Chromium's shared memory lives there (Playwright always launches with
/// <c>--disable-dev-shm-usage</c>), and a 128 MB tmpfs was measured to run full while the login callback page loads
/// (<c>net::ERR_INSUFFICIENT_RESOURCES</c>, no <c>login/finish</c>). 512 MB is the shipped size; below 256 MB the
/// <c>self-check</c> mode fails. Pure, so the threshold is tested without a container.
/// </summary>
public static class RenewerTmpSpace
{
    /// <summary>The smallest <c>/tmp</c> size the self-check accepts.</summary>
    public const long MinimumBytes = 256L * 1024 * 1024;

    public static bool IsSufficient(long totalBytes) => totalBytes >= MinimumBytes;
}
