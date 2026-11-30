using EmotePurge.BotAccountRenewer.Browser;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// The renewer's only entry point (plan #487 2.13). It lives in this project and needs nothing from Infrastructure, so the
/// number of Infrastructure entry points stays four.
/// </summary>
public static class BotAccountRenewerRegistration
{
    /// <summary>The handlers' connection lifetime: the cycle is a singleton and keeps its typed clients for the process' life.</summary>
    internal static readonly TimeSpan PooledConnectionLifetime = TimeSpan.FromMinutes(5);

    internal static readonly TimeSpan ApiTimeout = TimeSpan.FromSeconds(30);
    internal static readonly TimeSpan SevenTvTimeout = TimeSpan.FromSeconds(10);

    public static IServiceCollection AddBotAccountRenewer(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        services.AddOptions<BotAccountRenewerOptions>()
            .Bind(configuration.GetSection(BotAccountRenewerOptions.SectionName))
            .ValidateOnStart();
        services.AddSingleton<IPostConfigureOptions<BotAccountRenewerOptions>, BotAccountRenewerSecretFileReader>();
        services.AddSingleton<IValidateOptions<BotAccountRenewerOptions>, BotAccountRenewerOptionsValidator>();
        services.TryAddSingleton(TimeProvider.System);

        services.AddHttpClient<IBotAccountRenewalApiClient, BotAccountRenewalApiClient>((provider, client) =>
            {
                var address = provider.GetRequiredService<IOptions<BotAccountRenewerOptions>>().Value.ApiBaseUrl;
                if (Uri.TryCreate(address, UriKind.Absolute, out var baseAddress))
                {
                    client.BaseAddress = baseAddress.AbsoluteUri.EndsWith('/') ? baseAddress : new Uri(baseAddress.AbsoluteUri + "/");
                }

                client.Timeout = ApiTimeout;
            })
            .UseSocketsHttpHandler((handler, _) =>
            {
                handler.PooledConnectionLifetime = PooledConnectionLifetime;
                handler.AllowAutoRedirect = false;
            })
            .RemoveAllLoggers();

        services.AddHttpClient<ISevenTvUsersMeClient, SevenTvUsersMeClient>(client => client.Timeout = SevenTvTimeout)
            .UseSocketsHttpHandler((handler, _) =>
            {
                handler.PooledConnectionLifetime = PooledConnectionLifetime;
                handler.AllowAutoRedirect = false;
            })
            .RemoveAllLoggers();

        services.AddSingleton<IBotAccountCookieStore, FileBotAccountCookieStore>();
        services.AddSingleton<ITwitchSessionLoginDriver, PlaywrightTwitchSessionLoginDriver>();
        services.AddSingleton<IBotAccountRenewalCycle, BotAccountRenewalCycle>();
        services.AddHostedService<BotAccountRenewerWorker>();
        return services;
    }
}
