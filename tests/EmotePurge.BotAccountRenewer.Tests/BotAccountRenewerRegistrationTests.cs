using System.Net.Http;
using System.Security.Cryptography;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Xunit;

namespace EmotePurge.BotAccountRenewer.Tests;

// AddBotAccountRenewer (plan #487 T17): one hosted service, singleton cycle with typed clients whose handlers rotate their
// connections, and a start that stops on a missing or unusable address or secret without echoing a value.
public sealed class BotAccountRenewerRegistrationTests : IDisposable
{
    private static readonly string Secret = Base64Url(RandomNumberGenerator.GetBytes(32));

    private readonly string _directory = Directory.CreateTempSubdirectory("renewer-registration-").FullName;

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    [Fact]
    public void RegistersOneHostedService_AndEveryPart()
    {
        using var provider = Build(Enabled());

        Assert.IsType<BotAccountRenewerWorker>(Assert.Single(provider.GetServices<IHostedService>()));
        Assert.IsType<BotAccountRenewalCycle>(provider.GetRequiredService<IBotAccountRenewalCycle>());
        Assert.IsType<FileBotAccountCookieStore>(provider.GetRequiredService<IBotAccountCookieStore>());
        Assert.Equal("PlaywrightTwitchSessionLoginDriver", provider.GetRequiredService<ITwitchSessionLoginDriver>().GetType().Name);
        Assert.Same(provider.GetRequiredService<IBotAccountRenewalCycle>(), provider.GetRequiredService<IBotAccountRenewalCycle>());
    }

    [Fact]
    public void TheApiClient_HasTheConfiguredBaseAddress()
    {
        using var provider = Build(Enabled(apiBaseUrl: "https://emotepurge.example/sub"));
        var factory = provider.GetRequiredService<IHttpClientFactory>();

        using var client = factory.CreateClient(typeof(IBotAccountRenewalApiClient).Name);

        Assert.Equal(new Uri("https://emotepurge.example/sub/"), client.BaseAddress);
        Assert.Equal(BotAccountRenewerRegistration.ApiTimeout, client.Timeout);
    }

    [Theory]
    [InlineData(nameof(IBotAccountRenewalApiClient))]
    [InlineData(nameof(ISevenTvUsersMeClient))]
    public void EveryTypedClient_RotatesItsConnections_AndFollowsNoRedirect(string name)
    {
        using var provider = Build(Enabled());
        var handler = provider.GetRequiredService<IHttpMessageHandlerFactory>().CreateHandler(name);

        while (handler is DelegatingHandler delegating)
        {
            handler = delegating.InnerHandler!;
        }

        var sockets = Assert.IsType<SocketsHttpHandler>(handler);
        Assert.Equal(BotAccountRenewerRegistration.PooledConnectionLifetime, sockets.PooledConnectionLifetime);
        Assert.False(sockets.AllowAutoRedirect);
    }

    [Fact]
    public void Disabled_StartsWithoutAddressOrSecret()
    {
        using var provider = Build(new Dictionary<string, string?> { ["BotAccountRenewer:Enabled"] = "false" });

        Assert.False(provider.GetRequiredService<IOptions<BotAccountRenewerOptions>>().Value.Enabled);
    }

    [Theory]
    [InlineData(null, "ApiBaseUrl")]
    [InlineData("http://emotepurge.example/", "ApiBaseUrl")]
    [InlineData("https://emotepurge.example/?x=1", "ApiBaseUrl")]
    [InlineData("relative/path", "ApiBaseUrl")]
    public void Enabled_WithAnUnusableAddress_StopsTheStart(string? address, string named)
    {
        using var provider = Build(Enabled(apiBaseUrl: address));

        var ex = Assert.Throws<OptionsValidationException>(() => provider.GetRequiredService<IOptions<BotAccountRenewerOptions>>().Value);
        Assert.Contains(named, ex.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("")]
    [InlineData("short")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB")]
    public void Enabled_WithAnUnusableSecret_StopsTheStart_WithoutEchoingIt(string secret)
    {
        using var provider = Build(Enabled(secret: secret));

        var ex = Assert.Throws<OptionsValidationException>(() => provider.GetRequiredService<IOptions<BotAccountRenewerOptions>>().Value);
        Assert.Contains("Secret", ex.Message, StringComparison.Ordinal);
        if (secret.Length > 0)
        {
            Assert.DoesNotContain(secret, ex.Message, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void SecretFile_WinsOverTheSetting_AndATrailingNewlineIsTolerated()
    {
        var file = Path.Combine(_directory, "secret");
        File.WriteAllText(file, Secret + "\n");
        var settings = Enabled(secret: "not-the-one");
        settings["BotAccountRenewer:SecretFile"] = file;

        using var provider = Build(settings);

        Assert.Equal(Secret, provider.GetRequiredService<IOptions<BotAccountRenewerOptions>>().Value.Secret);
    }

    [Fact]
    public void UnreadableSecretFile_StopsTheStart()
    {
        var settings = Enabled();
        settings["BotAccountRenewer:SecretFile"] = Path.Combine(_directory, "missing");

        using var provider = Build(settings);

        Assert.Throws<OptionsValidationException>(() => provider.GetRequiredService<IOptions<BotAccountRenewerOptions>>().Value);
    }

    [Theory]
    [InlineData("https://emotepurge.example/", true)]
    [InlineData("http://api:8080/", true)]
    [InlineData("http://localhost:5151/", true)]
    [InlineData("http://127.0.0.1:5151/", true)]
    [InlineData("http://192.168.1.10/", false)]
    [InlineData("http://emotepurge.example/", false)]
    [InlineData("https://user:pw@emotepurge.example/", false)]
    [InlineData("ftp://emotepurge.example/", false)]
    public void ApiBaseUrl_Rule(string address, bool usable)
    {
        Assert.Equal(usable, BotAccountRenewerOptionsValidator.IsUsableApiBaseUrl(address));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(61)]
    public void TickInterval_OutOfRange_StopsTheStart(int minutes)
    {
        var settings = Enabled();
        settings["BotAccountRenewer:TickIntervalMinutes"] = minutes.ToString(System.Globalization.CultureInfo.InvariantCulture);

        using var provider = Build(settings);

        Assert.Throws<OptionsValidationException>(() => provider.GetRequiredService<IOptions<BotAccountRenewerOptions>>().Value);
    }

    private Dictionary<string, string?> Enabled(string? apiBaseUrl = "https://emotepurge.example/", string? secret = null) => new()
    {
        ["BotAccountRenewer:Enabled"] = "true",
        ["BotAccountRenewer:ApiBaseUrl"] = apiBaseUrl,
        ["BotAccountRenewer:Secret"] = secret ?? Secret,
        ["BotAccountRenewer:DataDirectory"] = _directory,
    };

    private static ServiceProvider Build(Dictionary<string, string?> settings)
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddBotAccountRenewer(configuration);
        return services.BuildServiceProvider();
    }

    private static string Base64Url(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
