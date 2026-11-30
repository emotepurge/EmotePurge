using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// The renewer's one hosted service (plan #487 2.13): every <see cref="BotAccountRenewerOptions.TickIntervalMinutes"/> one
/// <see cref="IBotAccountRenewalCycle"/>, strictly one after the other. Switched off it writes one log line and only keeps
/// the heartbeat file fresh: no tick, no browser. A failed tick is one log line (the exception type, never its message,
/// which could carry an address) and the loop goes on.
/// <para>
/// The heartbeat file is touched before and after every tick and every minute while waiting; a tick is bounded by the
/// driver's budget and the lease, so the image's HEALTHCHECK (ten minutes) only fails for a hung process.
/// </para>
/// </summary>
public sealed partial class BotAccountRenewerWorker(
    IOptions<BotAccountRenewerOptions> options,
    IBotAccountRenewalCycle cycle,
    TimeProvider timeProvider,
    ILogger<BotAccountRenewerWorker> logger) : BackgroundService
{
    internal static readonly TimeSpan HeartbeatInterval = TimeSpan.FromMinutes(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var settings = options.Value;
        if (!settings.Enabled)
        {
            LogDisabled();
            while (!stoppingToken.IsCancellationRequested)
            {
                Touch(settings.HeartbeatFilePath);
                if (!await WaitAsync(HeartbeatInterval, stoppingToken))
                {
                    return;
                }
            }

            return;
        }

        LogStarted(settings.TickIntervalMinutes);
        var interval = TimeSpan.FromMinutes(settings.TickIntervalMinutes);
        while (!stoppingToken.IsCancellationRequested)
        {
            Touch(settings.HeartbeatFilePath);
            try
            {
                await cycle.RunOnceAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                LogTickFailed(ex.GetType().Name);
            }

            Touch(settings.HeartbeatFilePath);
            for (var waited = TimeSpan.Zero; waited < interval; waited += HeartbeatInterval)
            {
                var step = interval - waited < HeartbeatInterval ? interval - waited : HeartbeatInterval;
                if (!await WaitAsync(step, stoppingToken))
                {
                    return;
                }

                Touch(settings.HeartbeatFilePath);
            }
        }
    }

    private async Task<bool> WaitAsync(TimeSpan delay, CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(delay, timeProvider, stoppingToken);
            return true;
        }
        catch (OperationCanceledException)
        {
            return false;
        }
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Bot account renewer is switched off (BotAccountRenewer:Enabled): no tick, no browser.")]
    private partial void LogDisabled();

    [LoggerMessage(Level = LogLevel.Information, Message = "Bot account renewer started: one tick every {Minutes} minutes.")]
    private partial void LogStarted(int minutes);

    [LoggerMessage(Level = LogLevel.Error, Message = "Renewal tick failed ({ExceptionType}); next tick as scheduled.")]
    private partial void LogTickFailed(string exceptionType);

    internal static void Touch(string? path)
    {
        if (string.IsNullOrWhiteSpace(path))
        {
            return;
        }

        try
        {
            if (File.Exists(path))
            {
                File.SetLastWriteTimeUtc(path, DateTime.UtcNow);
            }
            else
            {
                File.WriteAllBytes(path, []);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // A missing heartbeat makes the container unhealthy, which is the signal; nothing else to do here.
        }
    }
}
