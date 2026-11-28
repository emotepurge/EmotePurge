using System.Diagnostics;
using System.Globalization;
using Microsoft.Playwright;

namespace EmotePurge.BotAccountRenewer.Browser;

/// <summary>
/// Diagnostic mode <c>self-check</c> (plan #487 T17): proves on the host, under the container's own hardening, what the
/// suites cannot. (1) The headless shell starts with the sandbox and the renewer's launch options on <c>about:blank</c>,
/// and every renderer runs in its own user namespace with a seccomp filter, no process carrying <c>--no-sandbox</c>.
/// (2) A page that never returns is ended by the same budget path as a login run (<see cref="ChromiumSession"/>), and
/// afterwards no browser process and no zombie is left. (3) A navigation to a host off the list fails at Chromium's
/// resolver (<see cref="RenewerBrowserPolicy.HostResolverRules"/>) without any route handler, i.e. the layer that also
/// covers redirect hops is active: <c>localhost</c> answers with a name error instead of a refused connection. No network,
/// no cookie, no secret; Linux only (reads <c>/proc</c>). Exit code 0 when all three hold.
/// </summary>
internal static class BrowserSelfCheck
{
    // Off the host list and never on the network: without the resolver rules this is a refused connection (a port
    // Chromium does not block as unsafe, so the outcome tells the two apart).
    private const string OffListAddress = "https://localhost:8443/";

    private static readonly TimeSpan SandboxBudget = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan HangBudget = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan SettleBudget = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan ResolverBudget = TimeSpan.FromSeconds(30);

    public static async Task<int> RunAsync(TextWriter output)
    {
        if (!OperatingSystem.IsLinux())
        {
            await output.WriteLineAsync("self-check: Linux only (reads /proc).");
            return 2;
        }

        var before = ProcessCensus.Take();
        await output.WriteLineAsync($"self-check: uid={Uid()} processes before={before.Alive} zombies={before.Zombies}");

        var tmpOk = await CheckTmpAsync(output);
        var sandboxOk = await CheckSandboxAsync(output);
        var hangOk = await CheckHangAsync(output);
        var resolverOk = await CheckResolverAsync(output);

        var after = await SettleAsync(before.Alive);
        var leftOk = after.Alive <= before.Alive && after.Zombies == 0;
        await output.WriteLineAsync($"self-check: processes after={after.Alive} zombies={after.Zombies} leftover={(leftOk ? "none" : "PRESENT")}");

        var pass = tmpOk && sandboxOk && hangOk && resolverOk && leftOk;
        await output.WriteLineAsync($"self-check: pass={pass.ToString().ToLowerInvariant()}");
        return pass ? 0 : 1;
    }

    // Chromium's shared memory lives in TMPDIR (Playwright passes --disable-dev-shm-usage); a too small /tmp makes pages
    // fail with ERR_INSUFFICIENT_RESOURCES, so a misconfigured host is caught here before the first renewal.
    private static async Task<bool> CheckTmpAsync(TextWriter output)
    {
        try
        {
            var total = new DriveInfo(Path.GetTempPath()).TotalSize;
            var ok = RenewerTmpSpace.IsSufficient(total);
            await output.WriteLineAsync(string.Create(
                CultureInfo.InvariantCulture,
                $"self-check: tmp size={total / (1024 * 1024)} MiB required>={RenewerTmpSpace.MinimumBytes / (1024 * 1024)} MiB ok={ok.ToString().ToLowerInvariant()}"));
            return ok;
        }
        catch (Exception ex) when (ex is IOException or ArgumentException or UnauthorizedAccessException)
        {
            await output.WriteLineAsync($"self-check: tmp size unreadable ({ex.GetType().Name})");
            return false;
        }
    }

    private static async Task<bool> CheckSandboxAsync(TextWriter output)
    {
        using var budget = new CancellationTokenSource(SandboxBudget);
        try
        {
            await using var session = await ChromiumSession.LaunchAsync(budget.Token);
            var page = await session.Browser.NewPageAsync();
            await page.GotoAsync("about:blank");
            var rows = SandboxEvidence.Collect();
            foreach (var row in rows)
            {
                await output.WriteLineAsync($"self-check: process type={row.Type} noSandboxFlag={row.NoSandboxFlag} ownUserNs={row.OwnUserNamespace} seccomp={row.Seccomp}");
            }

            var renderers = rows.Where(r => r.Type == "renderer").ToList();
            var ok = renderers.Count > 0
                && renderers.All(r => r.OwnUserNamespace == true && r.Seccomp == "2")
                && rows.All(r => !r.NoSandboxFlag);
            await output.WriteLineAsync($"self-check: chromium {session.Browser.Version} sandbox ok={ok.ToString().ToLowerInvariant()}");
            return ok;
        }
        catch (Exception ex)
        {
            await output.WriteLineAsync($"self-check: launch failed ({ex.GetType().Name}): {ex.Message.Split('\n', 2)[0]}");
            return false;
        }
    }

    // A script that never returns stands for a hanging page; the budget must end it like a login run's.
    private static async Task<bool> CheckHangAsync(TextWriter output)
    {
        var started = Stopwatch.GetTimestamp();
        using var budget = new CancellationTokenSource(HangBudget);
        try
        {
            await using var session = await ChromiumSession.LaunchAsync(budget.Token);
            var page = await session.Browser.NewPageAsync();
            await page.EvaluateAsync("() => { for (;;) { } }");
            await output.WriteLineAsync("self-check: hang script returned (unexpected)");
            return false;
        }
        catch (Exception ex) when (ex is PlaywrightException or OperationCanceledException or TimeoutException)
        {
            var elapsed = Stopwatch.GetElapsedTime(started);
            var ok = elapsed < HangBudget + TimeSpan.FromSeconds(10);
            await output.WriteLineAsync(string.Create(
                CultureInfo.InvariantCulture, $"self-check: hang ended after {elapsed.TotalSeconds:F1} s by the budget ok={ok.ToString().ToLowerInvariant()}"));
            return ok;
        }
    }

    // No route handler here on purpose: only the resolver rules can turn this into a name error.
    private static async Task<bool> CheckResolverAsync(TextWriter output)
    {
        using var budget = new CancellationTokenSource(ResolverBudget);
        try
        {
            await using var session = await ChromiumSession.LaunchAsync(budget.Token);
            var page = await session.Browser.NewPageAsync();
            var started = Stopwatch.GetTimestamp();
            string error;
            try
            {
                await page.GotoAsync(OffListAddress, new PageGotoOptions { Timeout = 10_000 });
                error = "(loaded)";
            }
            catch (PlaywrightException ex)
            {
                error = ex.Message.Split('\n', 2)[0];
            }

            var elapsed = Stopwatch.GetElapsedTime(started);
            var ok = error.Contains("net::ERR_NAME_NOT_RESOLVED", StringComparison.Ordinal) && elapsed < TimeSpan.FromSeconds(5);
            var outcome = error.Contains("net::ERR_NAME_NOT_RESOLVED", StringComparison.Ordinal) ? "name not resolved" : error;
            await output.WriteLineAsync(string.Create(
                CultureInfo.InvariantCulture,
                $"self-check: off-list host {new Uri(OffListAddress).Host} -> {outcome} after {elapsed.TotalMilliseconds:F0} ms ok={ok.ToString().ToLowerInvariant()}"));
            return ok;
        }
        catch (Exception ex) when (ex is PlaywrightException or OperationCanceledException or TimeoutException)
        {
            await output.WriteLineAsync($"self-check: resolver check failed ({ex.GetType().Name}): {ex.Message.Split('\n', 2)[0]}");
            return false;
        }
    }

    private static async Task<ProcessCensus> SettleAsync(int expected)
    {
        var started = Stopwatch.GetTimestamp();
        var census = ProcessCensus.Take();
        while ((census.Alive > expected || census.Zombies > 0) && Stopwatch.GetElapsedTime(started) < SettleBudget)
        {
            await Task.Delay(250);
            census = ProcessCensus.Take();
        }

        return census;
    }

    private static string Uid()
    {
        var status = File.ReadAllText("/proc/self/status");
        var line = status.Split('\n').FirstOrDefault(l => l.StartsWith("Uid:", StringComparison.Ordinal)) ?? "Uid: ?";
        return line[4..].Trim().Split('\t', ' ')[0];
    }

    // All processes visible in this PID namespace, split into alive and zombie.
    private sealed record ProcessCensus(int Alive, int Zombies)
    {
        public static ProcessCensus Take()
        {
            var alive = 0;
            var zombies = 0;
            foreach (var directory in Directory.EnumerateDirectories("/proc"))
            {
                if (!int.TryParse(Path.GetFileName(directory), out _))
                {
                    continue;
                }

                try
                {
                    var stat = File.ReadAllText(Path.Combine(directory, "stat"));
                    var state = stat[(stat.LastIndexOf(')') + 2)..].Split(' ')[0];
                    if (state == "Z")
                    {
                        zombies++;
                    }
                    else
                    {
                        alive++;
                    }
                }
                catch (IOException)
                {
                    // Gone meanwhile.
                }
            }

            return new ProcessCensus(alive, zombies);
        }
    }

    // The descendants of this process with their sandbox properties (as the G0b kit's check).
    private static class SandboxEvidence
    {
        public static IReadOnlyList<SandboxRow> Collect()
        {
            var children = new Dictionary<int, List<int>>();
            foreach (var directory in Directory.EnumerateDirectories("/proc"))
            {
                if (!int.TryParse(Path.GetFileName(directory), out var pid))
                {
                    continue;
                }

                try
                {
                    var stat = File.ReadAllText(Path.Combine(directory, "stat"));
                    var parent = int.Parse(stat[(stat.LastIndexOf(')') + 2)..].Split(' ')[1], CultureInfo.InvariantCulture);
                    if (!children.TryGetValue(parent, out var list))
                    {
                        children[parent] = list = [];
                    }

                    list.Add(pid);
                }
                catch (IOException)
                {
                }
            }

            var ownUserNamespace = ReadLink("/proc/self/ns/user");
            var rows = new List<SandboxRow>();
            var queue = new Queue<int>([Environment.ProcessId]);
            while (queue.TryDequeue(out var current))
            {
                foreach (var child in children.GetValueOrDefault(current) ?? [])
                {
                    queue.Enqueue(child);
                    try
                    {
                        var arguments = File.ReadAllText($"/proc/{child}/cmdline").Split('\0', ' ');
                        var type = arguments.FirstOrDefault(a => a.StartsWith("--type=", StringComparison.Ordinal))?[7..]
                            ?? (arguments.Any(a => a.Contains("headless_shell", StringComparison.Ordinal) || a.Contains("chrom", StringComparison.Ordinal)) ? "browser" : "other");
                        var seccomp = File.ReadAllText($"/proc/{child}/status").Split('\n')
                            .FirstOrDefault(l => l.StartsWith("Seccomp:", StringComparison.Ordinal))?[8..].Trim();
                        var userNamespace = ReadLink($"/proc/{child}/ns/user");
                        bool? own = userNamespace is null || ownUserNamespace is null ? null : userNamespace != ownUserNamespace;
                        rows.Add(new SandboxRow(type, arguments.Contains("--no-sandbox"), own, seccomp));
                    }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                    {
                    }
                }
            }

            return rows;
        }

        private static string? ReadLink(string path)
        {
            try
            {
                return new FileInfo(path).LinkTarget;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                return null;
            }
        }
    }

    private sealed record SandboxRow(string Type, bool NoSandboxFlag, bool? OwnUserNamespace, string? Seccomp);
}
