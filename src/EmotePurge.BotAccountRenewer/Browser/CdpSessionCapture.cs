using System.Globalization;
using Microsoft.Playwright;

namespace EmotePurge.BotAccountRenewer.Browser;

/// <summary>
/// The attaching half of <see cref="CaptureSessionCommand"/>: connects over CDP to <c>127.0.0.1</c> only, never launches a
/// browser, reads whether 7TV is logged in (a boolean, never the token) and the default context's cookies, then
/// disconnects without closing the operator's browser. Verified live (T20), not by the suites.
/// </summary>
internal static class CdpSessionCapture
{
    private const string LoggedInScript = "() => { try { return !!localStorage.getItem('7tv-token'); } catch { return false; } }";

    public static async Task<CapturedBrowserState> CaptureAsync(int port, CancellationToken cancellationToken)
    {
        using var playwright = await Playwright.CreateAsync();
        var endpoint = string.Create(CultureInfo.InvariantCulture, $"http://127.0.0.1:{port}");
        var browser = await playwright.Chromium.ConnectOverCDPAsync(endpoint, new BrowserTypeConnectOverCDPOptions { Timeout = 15_000 })
            .WaitAsync(cancellationToken);
        var context = browser.Contexts.FirstOrDefault()
            ?? throw new InvalidOperationException("The attached browser has no default context.");

        var page = context.Pages.FirstOrDefault(p => IsSevenTv(p.Url));
        var opened = page is null;
        if (page is null)
        {
            page = await context.NewPageAsync();
            await page.GotoAsync(RenewalPageClassifier.StartAddress, new PageGotoOptions { WaitUntil = WaitUntilState.DOMContentLoaded, Timeout = 30_000 });
        }

        var loggedIn = await page.EvaluateAsync<bool>(LoggedInScript);
        var cookies = (await context.CookiesAsync()).Select(RenewerBrowserPolicy.FromPlaywright).ToList();
        if (opened)
        {
            await page.CloseAsync();
        }

        // No browser.CloseAsync: disposing Playwright disconnects and leaves the operator's browser running.
        return new CapturedBrowserState(loggedIn, cookies);
    }

    private static bool IsSevenTv(string address) =>
        Uri.TryCreate(address, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps && uri.Host == "7tv.app";
}
