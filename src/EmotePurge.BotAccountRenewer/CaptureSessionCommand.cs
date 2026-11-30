using System.Globalization;
using EmotePurge.Core.Services;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// Helper mode <c>capture-session --out &lt;file&gt; [--port &lt;n&gt;]</c> (plan #487 2.13 Revision 5b, spec 18.2, AK121).
/// Runs on an operator's machine via <c>dotnet run</c>, never in the image, and <b>never starts a browser</b>: it attaches
/// over CDP to a Chromium the operator started by hand with a fresh data directory and a debug port bound to
/// <c>127.0.0.1</c> (the address is fixed; only the port is a parameter), checks that 7TV is logged in
/// (<c>localStorage["7tv-token"]</c> present; the value is never read or printed) and writes the session file through
/// <see cref="TwitchSessionCookieSet.Export"/>: only the required cookies with all attributes and the conservative expiry,
/// mode 600, never the 7TV JWT, nothing at all when a check fails.
/// </summary>
public static class CaptureSessionCommand
{
    public const string ModeName = "capture-session";

    /// <summary>Chromium's usual debug port.</summary>
    public const int DefaultPort = 9222;

    public static async Task<int> RunAsync(
        IReadOnlyList<string> arguments,
        TextWriter output,
        Func<int, CancellationToken, Task<CapturedBrowserState>> capture,
        TimeProvider timeProvider,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(capture);
        if (ParseArguments(arguments) is not { } parsed)
        {
            await output.WriteLineAsync($"usage: {ModeName} --out <file> [--port <1024-65535, default {DefaultPort}>]");
            return 2;
        }

        CapturedBrowserState state;
        try
        {
            state = await capture(parsed.Port, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            await output.WriteLineAsync($"capture-session: could not attach to 127.0.0.1:{parsed.Port} ({ex.GetType().Name}); is the browser running with --remote-debugging-port={parsed.Port} --remote-debugging-address=127.0.0.1?");
            return 1;
        }

        return await WriteAsync(state, parsed.OutputPath, output, timeProvider.GetUtcNow().UtcDateTime);
    }

    /// <summary>The export step on its own: checks, then writes atomically with mode 600, or writes nothing.</summary>
    public static async Task<int> WriteAsync(CapturedBrowserState state, string outputPath, TextWriter output, DateTime nowUtc)
    {
        ArgumentNullException.ThrowIfNull(state);
        if (!state.SevenTvLoggedIn)
        {
            await output.WriteLineAsync("capture-session: 7TV is not logged in in that browser (no 7tv-token on 7tv.app); nothing written.");
            return 1;
        }

        var export = TwitchSessionCookieSet.Export(state.Cookies, nowUtc);
        if (export.Content is null)
        {
            await output.WriteLineAsync($"capture-session: the Twitch session does not pass the form check ({export.Problem}); nothing written.");
            return 1;
        }

        SessionFileWriter.WriteAtomic(outputPath, export.Content);
        await output.WriteLineAsync(string.Create(
            CultureInfo.InvariantCulture,
            $"capture-session: wrote {TwitchSessionCookieSet.RequiredNames.Count} cookie(s), session until {export.SessionExpiresAtUtc:yyyy-MM-dd} (conservative), mode 600. Copy it as incoming.json next to the renewer's session file, then delete it here, close the browser and delete its data directory."));
        return 0;
    }

    internal static CaptureSessionArguments? ParseArguments(IReadOnlyList<string> arguments)
    {
        string? outputPath = null;
        var port = DefaultPort;
        for (var i = 0; i < arguments.Count; i++)
        {
            switch (arguments[i])
            {
                case "--out" when i + 1 < arguments.Count && outputPath is null:
                    outputPath = arguments[++i];
                    break;
                case "--port" when i + 1 < arguments.Count
                    && int.TryParse(arguments[i + 1], NumberStyles.None, CultureInfo.InvariantCulture, out var value) && value is >= 1024 and <= 65535:
                    port = value;
                    i++;
                    break;
                default:
                    return null;
            }
        }

        return string.IsNullOrWhiteSpace(outputPath) ? null : new CaptureSessionArguments(outputPath, port);
    }
}

/// <summary>What the attached browser holds: whether 7TV is logged in, and its cookies (all domains).</summary>
public sealed record CapturedBrowserState(bool SevenTvLoggedIn, IReadOnlyList<TwitchSessionCookie> Cookies);

internal sealed record CaptureSessionArguments(string OutputPath, int Port);
