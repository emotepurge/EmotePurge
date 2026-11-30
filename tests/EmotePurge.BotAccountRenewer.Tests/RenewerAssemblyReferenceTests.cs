using System.Xml.Linq;
using Xunit;

namespace EmotePurge.BotAccountRenewer.Tests;

// AK110 (structure part): the renewer references Core and nothing else of this solution, and no persistence, cache or
// web host technology: it knows neither a connection string nor a token key. Plain reflection, like
// CoreAssemblyReferenceTests.
public class RenewerAssemblyReferenceTests
{
    private static readonly string[] ForbiddenPrefixes =
    [
        "Microsoft.EntityFrameworkCore",
        "Npgsql",
        "StackExchange.Redis",
        "Microsoft.AspNetCore",
    ];

    [Fact]
    public void Renewer_ReferencesOnlyCore_OfThisSolution()
    {
        var references = typeof(BotAccountRenewerWorker).Assembly.GetReferencedAssemblies()
            .Select(r => r.Name ?? string.Empty)
            .Where(n => n.StartsWith("EmotePurge.", StringComparison.Ordinal))
            .ToList();

        Assert.Equal(["EmotePurge.Core"], references);
    }

    [Fact]
    public void Renewer_ReferencesNoPersistenceCacheOrWebHost()
    {
        var violations = typeof(BotAccountRenewerWorker).Assembly.GetReferencedAssemblies()
            .Select(r => r.Name ?? string.Empty)
            .Where(n => ForbiddenPrefixes.Any(p => n.StartsWith(p, StringComparison.Ordinal)))
            .ToList();

        Assert.Empty(violations);
    }

    [Fact]
    public void ProjectFile_HasOneProjectReference_ToCore()
    {
        var project = XDocument.Load(Path.Combine(RepositoryRoot(), "src", "EmotePurge.BotAccountRenewer", "EmotePurge.BotAccountRenewer.csproj"));

        var references = project.Descendants("ProjectReference").Select(e => e.Attribute("Include")!.Value).ToList();

        Assert.Equal([@"..\EmotePurge.Core\EmotePurge.Core.csproj"], references);
    }

    [Fact]
    public void Options_KnowNoConnectionStringAndNoKey()
    {
        var names = typeof(BotAccountRenewerOptions).GetProperties().Select(p => p.Name).ToList();

        Assert.DoesNotContain(names, n => n.Contains("Connection", StringComparison.OrdinalIgnoreCase) || n.Contains("Key", StringComparison.OrdinalIgnoreCase));
    }

    private static string RepositoryRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "EmotePurge.slnx")))
        {
            directory = directory.Parent;
        }

        return directory?.FullName ?? throw new InvalidOperationException("Repository root not found.");
    }
}
