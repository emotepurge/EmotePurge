using System.Net;
using EmotePurge.Core.Services;
using Microsoft.Extensions.Options;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// Configuration section <c>BotAccountRenewer</c> (plan #487 2.13, spec 18.2 to 18.6). The renewer knows only where the
/// API is, its own machine secret and the directory of the cookie file: no connection string, no token key (AK110).
/// </summary>
public sealed class BotAccountRenewerOptions
{
    public const string SectionName = "BotAccountRenewer";

    /// <summary>Off by default: one log line, then idle (no tick, no browser), still alive for the health check.</summary>
    public bool Enabled { get; set; }

    /// <summary>
    /// Base address of the API, for example <c>https://emotepurge.app/</c>. HTTPS, except for a loopback address or a
    /// single-label host name (a service name on a local Docker network, e.g. <c>http://api:8080/</c>).
    /// </summary>
    public string? ApiBaseUrl { get; set; }

    /// <summary>
    /// The machine secret (32 random bytes, unpadded base64url, spec 18.5). Prefer <see cref="SecretFile"/>: a value given
    /// as an environment variable is removed from the process environment at start, so no child process inherits it, but
    /// stays readable in the start environment of the process.
    /// </summary>
    public string? Secret { get; set; }

    /// <summary>A file holding the machine secret (e.g. a Docker secret under <c>/run/secrets/</c>); wins over <see cref="Secret"/>.</summary>
    public string? SecretFile { get; set; }

    /// <summary>The one writable volume: the active cookie file, the incoming file and the rejected one (spec 18.2).</summary>
    public string DataDirectory { get; set; } = "/data";

    /// <summary>Touched by the worker loop; the image's HEALTHCHECK reads its age. Empty = no heartbeat file.</summary>
    public string? HeartbeatFilePath { get; set; }

    /// <summary>Minutes between two ticks (spec 18.4: 5).</summary>
    public int TickIntervalMinutes { get; set; } = 5;
}

/// <summary>
/// Stops the start while the renewer is enabled and the API address or the secret is missing or unusable, without
/// naming a value (like the bot account's key checks). Nothing is checked while it is disabled.
/// </summary>
public sealed class BotAccountRenewerOptionsValidator : IValidateOptions<BotAccountRenewerOptions>
{
    public ValidateOptionsResult Validate(string? name, BotAccountRenewerOptions options)
    {
        if (!options.Enabled)
        {
            return ValidateOptionsResult.Success;
        }

        var failures = new List<string>();
        if (!IsUsableApiBaseUrl(options.ApiBaseUrl))
        {
            failures.Add($"{BotAccountRenewerOptions.SectionName}:ApiBaseUrl must be an absolute https address (http only for loopback or a single-label host).");
        }

        if (!BotAccountRenewerSecret.IsWellFormed(options.Secret))
        {
            failures.Add($"{BotAccountRenewerOptions.SectionName}:Secret (or SecretFile) is missing or not 32 bytes as unpadded base64url.");
        }

        if (string.IsNullOrWhiteSpace(options.DataDirectory))
        {
            failures.Add($"{BotAccountRenewerOptions.SectionName}:DataDirectory is required.");
        }

        if (options.TickIntervalMinutes is < 1 or > 60)
        {
            failures.Add($"{BotAccountRenewerOptions.SectionName}:TickIntervalMinutes must be between 1 and 60.");
        }

        return failures.Count == 0 ? ValidateOptionsResult.Success : ValidateOptionsResult.Fail(failures);
    }

    internal static bool IsUsableApiBaseUrl(string? value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || !string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.UserInfo))
        {
            return false;
        }

        if (uri.Scheme == Uri.UriSchemeHttps)
        {
            return true;
        }

        return uri.Scheme == Uri.UriSchemeHttp
            && (uri.IsLoopback || (uri.HostNameType == UriHostNameType.Dns && !uri.Host.Contains('.'))
                || (IPAddress.TryParse(uri.Host, out var address) && IPAddress.IsLoopback(address)));
    }
}

/// <summary>Reads <see cref="BotAccountRenewerOptions.SecretFile"/> into <see cref="BotAccountRenewerOptions.Secret"/>.</summary>
public sealed class BotAccountRenewerSecretFileReader : IPostConfigureOptions<BotAccountRenewerOptions>
{
    public void PostConfigure(string? name, BotAccountRenewerOptions options)
    {
        if (!options.Enabled || string.IsNullOrWhiteSpace(options.SecretFile))
        {
            return;
        }

        try
        {
            options.Secret = File.ReadAllText(options.SecretFile).TrimEnd('\r', '\n');
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Left empty: the validator then stops the start without naming a path's content.
            options.Secret = null;
        }
    }
}
