using Microsoft.Playwright;

namespace EmotePurge.BotAccountRenewer.Browser;

/// <summary>
/// One Playwright instance with one launched headless shell, created per run and disposed afterwards (spec 18.6), under a
/// budget: when the budget token fires the browser is closed at once, which makes every pending call throw; disposing
/// closes it again (idempotent) and ends the Playwright driver process, which takes the browser's process tree with it.
/// Shared by the login driver and the self-check, so the hang path the self-check proves is the driver's own.
/// </summary>
internal sealed class ChromiumSession : IAsyncDisposable
{
    private static readonly TimeSpan CloseBudget = TimeSpan.FromSeconds(10);

    private readonly IPlaywright _playwright;
    private readonly CancellationTokenRegistration _budgetRegistration;

    private ChromiumSession(IPlaywright playwright, IBrowser browser, CancellationToken budget)
    {
        _playwright = playwright;
        Browser = browser;
        _budgetRegistration = budget.Register(() => _ = CloseQuietlyAsync());
    }

    public IBrowser Browser { get; }

    public static async Task<ChromiumSession> LaunchAsync(CancellationToken budget)
    {
        budget.ThrowIfCancellationRequested();
        var playwright = await Playwright.CreateAsync();
        try
        {
            var temporary = Path.GetTempPath().TrimEnd(Path.DirectorySeparatorChar);
            var browser = await playwright.Chromium.LaunchAsync(RenewerBrowserPolicy.LaunchOptions(temporary)).WaitAsync(budget);
            return new ChromiumSession(playwright, browser, budget);
        }
        catch
        {
            playwright.Dispose();
            throw;
        }
    }

    public async ValueTask DisposeAsync()
    {
        await _budgetRegistration.DisposeAsync();
        await CloseQuietlyAsync();
        _playwright.Dispose();
    }

    private async Task CloseQuietlyAsync()
    {
        try
        {
            await Browser.CloseAsync().WaitAsync(CloseBudget, CancellationToken.None); // cleanup must run even after the run budget fired
        }
        catch (Exception ex) when (ex is PlaywrightException or TimeoutException or ObjectDisposedException or InvalidOperationException)
        {
            // Already closed, crashed or hanging: disposing the Playwright instance ends the driver process and its children.
        }
    }
}
