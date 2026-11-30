using System.Diagnostics;
using EmotePurge.Core.Services;
using Microsoft.Extensions.Logging;
using Microsoft.Playwright;

namespace EmotePurge.BotAccountRenewer.Browser;

/// <summary>
/// The Playwright implementation of <see cref="ITwitchSessionLoginDriver"/> (plan #487 2.13, spec 18.4; flow of gate G0b,
/// <c>docs/nachtlaeufe/live-487-renewal-probe-2026-11-28.md</c>): <c>7tv.app/</c>, then 7TV's login address; it polls the
/// page and lets <see cref="RenewalPageClassifier"/> decide. No click, no input, no trace, HAR, video or screenshot. The
/// settings come from <see cref="RenewerBrowserPolicy"/>. Verified live (rule 11 and 16), not against fakes.
/// </summary>
internal sealed partial class PlaywrightTwitchSessionLoginDriver(ILogger<PlaywrightTwitchSessionLoginDriver> logger) : ITwitchSessionLoginDriver
{
    private const string TokenPresentScript = "() => { try { return !!localStorage.getItem('7tv-token'); } catch { return false; } }";
    private const string TokenScript = "() => localStorage.getItem('7tv-token')";

    private static readonly TimeSpan PollInterval = TimeSpan.FromMilliseconds(500);

    // The loop decides this long before the budget, so a token found late can still be read before the browser closes.
    private static readonly TimeSpan DecisionMargin = TimeSpan.FromSeconds(5);

    public async Task<TwitchSessionLoginResult> LoginAsync(
        IReadOnlyList<TwitchSessionCookie> cookies, TimeSpan budget, CancellationToken cancellationToken = default)
    {
        var started = Stopwatch.GetTimestamp();
        using var budgetCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        budgetCancellation.CancelAfter(budget);
        ChromiumSession session;
        try
        {
            session = await ChromiumSession.LaunchAsync(budgetCancellation.Token);
        }
        catch (PlaywrightException ex)
        {
            LogLaunchFailed(FirstLine(ex.Message));
            return TwitchSessionLoginResult.Failed(BotAccountRenewalCodes.Unavailable);
        }

        await using (session)
        {
            var trace = new TraceState();
            var budgetToken = budgetCancellation.Token;
            session.Browser.Disconnected += (_, _) => trace.BrowserGone |= !budgetToken.IsCancellationRequested;
            var context = await session.Browser.NewContextAsync(RenewerBrowserPolicy.ContextOptions(session.Browser.Version));
            await context.AddCookiesAsync(RenewerBrowserPolicy.ToPlaywright(cookies));
            await context.RouteAsync("**/*", route => RouteAsync(route, trace));
            var page = await context.NewPageAsync();
            Observe(page, trace);

            var deadline = started + (long)((budget - DecisionMargin).TotalSeconds * Stopwatch.Frequency);
            var verdict = await RunFlowAsync(page, trace, deadline, budgetCancellation.Token);
            var location = ToUri(SafeUrl(page));
            if (trace.OutOfSharedMemory)
            {
                LogOutOfSharedMemory();
            }

            LogEnded(verdict.IsToken ? "token" : verdict.ErrorCode!, RenewalPageClassifier.ForLog(location), (long)Stopwatch.GetElapsedTime(started).TotalMilliseconds);
            if (!verdict.IsToken)
            {
                return TwitchSessionLoginResult.Failed(verdict.ErrorCode!);
            }

            try
            {
                var token = await page.EvaluateAsync<string?>(TokenScript);
                var after = (await context.CookiesAsync()).Select(RenewerBrowserPolicy.FromPlaywright).ToList();
                return string.IsNullOrEmpty(token)
                    ? TwitchSessionLoginResult.Failed(BotAccountRenewalCodes.CallbackWithoutToken)
                    : TwitchSessionLoginResult.Succeeded(token, after);
            }
            catch (PlaywrightException)
            {
                return TwitchSessionLoginResult.Failed(budgetCancellation.IsCancellationRequested
                    ? BotAccountRenewalCodes.NavigationTimeout
                    : BotAccountRenewalCodes.Unavailable);
            }
        }
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "Browser launch failed: {Reason}")]
    private partial void LogLaunchFailed(string reason);

    [LoggerMessage(Level = LogLevel.Error, Message = "Browser out of shared memory (/tmp too small?): a request failed with ERR_INSUFFICIENT_RESOURCES, run ended as unavailable.")]
    private partial void LogOutOfSharedMemory();

    [LoggerMessage(Level = LogLevel.Information, Message = "Login run ended: {Outcome} on {Location} after {ElapsedMs} ms.")]
    private partial void LogEnded(string outcome, string location, long elapsedMs);

    private static async Task<RenewalPageVerdict> RunFlowAsync(IPage page, TraceState trace, long deadline, CancellationToken budget)
    {
        var last = new RenewalPageSnapshot(null, null, false);
        try
        {
            await GotoAsync(page, RenewalPageClassifier.StartAddress, null);
            await GotoAsync(page, RenewalPageClassifier.LoginAddress, RenewalPageClassifier.StartAddress);
            while (Stopwatch.GetTimestamp() < deadline)
            {
                last = await SnapshotAsync(page);
                if (RenewalPageClassifier.Decide(last, trace.ToRecord(), budgetExhausted: false) is { } verdict)
                {
                    return verdict;
                }

                await Task.Delay(PollInterval, budget);
            }
        }
        catch (OperationCanceledException)
        {
            // The budget ran out: decided below from the last snapshot.
        }
        catch (PlaywrightException)
        {
            if (!budget.IsCancellationRequested)
            {
                trace.BrowserGone = true;
            }
        }

        return RenewalPageClassifier.Decide(last, trace.ToRecord(), budgetExhausted: true)!;
    }

    // A navigation's failure is not the verdict: the events record what happened, the classifier decides.
    private static async Task GotoAsync(IPage page, string address, string? referer)
    {
        try
        {
            await page.GotoAsync(address, new PageGotoOptions { WaitUntil = WaitUntilState.DOMContentLoaded, Timeout = 30_000, Referer = referer });
        }
        catch (PlaywrightException) when (!page.IsClosed)
        {
        }
    }

    private static async Task<RenewalPageSnapshot> SnapshotAsync(IPage page)
    {
        var location = ToUri(SafeUrl(page));
        if (location is null)
        {
            return new RenewalPageSnapshot(null, null, false);
        }

        try
        {
            if (location.Host == "7tv.app")
            {
                return new RenewalPageSnapshot(location, null, await page.EvaluateAsync<bool>(TokenPresentScript));
            }

            return location.Host.EndsWith("twitch.tv", StringComparison.Ordinal)
                ? new RenewalPageSnapshot(location, await page.ContentAsync(), false)
                : new RenewalPageSnapshot(location, null, false);
        }
        catch (PlaywrightException) when (!page.IsClosed)
        {
            // Mid-navigation ("execution context was destroyed"): nothing to read this time.
            return new RenewalPageSnapshot(location, null, false);
        }
    }

    private static async Task RouteAsync(IRoute route, TraceState trace)
    {
        try
        {
            var request = route.Request;
            if (RenewerBrowserPolicy.IsAllowed(request.Url, request.ResourceType))
            {
                await route.ContinueAsync();
                return;
            }

            if (request.IsNavigationRequest && request.Frame.ParentFrame is null)
            {
                trace.BlockedNavigation = true;
            }

            await route.AbortAsync();
        }
        catch (PlaywrightException)
        {
            // The context closed under the route (budget, crash).
        }
    }

    private static void Observe(IPage page, TraceState trace)
    {
        page.FrameNavigated += (_, frame) =>
        {
            if (frame.ParentFrame is not null)
            {
                return;
            }

            trace.LocationLoaded = false;
            if (ToUri(frame.Url) is { Host: "7tv.app", AbsolutePath: "/login/callback" })
            {
                trace.CallbackSeen = true;
            }
        };
        page.Load += (_, _) => trace.LocationLoaded = true;

        // The route handler only sees the first address of a redirect chain; a redirect hop off the list is seen here (the
        // resolver rules fail it) and counts as the same blocked navigation.
        page.Request += (_, request) =>
        {
            if (request.IsNavigationRequest && request.Frame.ParentFrame is null && !RenewerBrowserPolicy.IsAllowed(request.Url, request.ResourceType))
            {
                trace.BlockedNavigation = true;
            }
        };
        page.Response += (_, response) =>
        {
            if (response.Request.IsNavigationRequest && response.Frame.ParentFrame is null && response.Status >= 500)
            {
                trace.ServerError = true;
            }
        };
        page.RequestFailed += (_, request) =>
        {
            if (request.IsNavigationRequest && request.Frame.ParentFrame is null
                && RenewerBrowserPolicy.IsNetworkFailureOnAllowedHost(request.Url, request.ResourceType, request.Failure))
            {
                trace.NetworkError = true;
            }
        };
        page.RequestFailed += (_, request) =>
        {
            if (RenewerBrowserPolicy.IsOutOfSharedMemory(
                    request.ResourceType, request.Failure, trace.CallbackSeen, request.IsNavigationRequest && request.Frame.ParentFrame is null))
            {
                trace.OutOfSharedMemory = true;
            }
        };
        page.Crash += (_, _) => trace.BrowserGone = true;
    }

    private static string? SafeUrl(IPage page)
    {
        try
        {
            return page.Url;
        }
        catch (PlaywrightException)
        {
            return null;
        }
    }

    private static Uri? ToUri(string? address) => Uri.TryCreate(address, UriKind.Absolute, out var uri) ? uri : null;

    // A launch error carries the browser's own log; its first line is enough and holds no address with a query.
    private static string FirstLine(string message)
    {
        var line = message.Split('\n', 2)[0];
        var query = line.IndexOf('?', StringComparison.Ordinal);
        return (query >= 0 ? line[..query] : line).Trim();
    }

    // Written by Playwright's event threads, read by the polling loop; plain flags, set once and read later.
    private sealed class TraceState
    {
        public volatile bool LocationLoaded;
        public volatile bool CallbackSeen;
        public volatile bool BlockedNavigation;
        public volatile bool ServerError;
        public volatile bool NetworkError;
        public volatile bool BrowserGone;
        public volatile bool OutOfSharedMemory;

        public RenewalRunTrace ToRecord() => new(LocationLoaded, CallbackSeen, BlockedNavigation, ServerError, NetworkError, BrowserGone, OutOfSharedMemory);
    }
}
