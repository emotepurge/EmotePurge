using System.Collections;

namespace EmotePurge.BotAccountRenewer;

/// <summary>
/// Takes the machine secret out of the process environment (spec 18.6) so neither the Playwright driver nor the browser
/// inherits it. Every spelling the configuration system reads as the key <c>BotAccountRenewer:Secret</c> goes: the
/// <c>__</c> and the <c>:</c> form, in any letter case. <c>SecretFile</c> is a path, not the secret, and stays.
/// </summary>
public static class BotAccountRenewerSecretEnvironment
{
    private static readonly string Key = $"{BotAccountRenewerOptions.SectionName}:Secret";

    /// <summary>Whether the variable <paramref name="name"/> would be read as the secret setting.</summary>
    public static bool IsSecretVariable(string name) =>
        string.Equals(name.Replace("__", ":", StringComparison.Ordinal), Key, StringComparison.OrdinalIgnoreCase);

    /// <summary>Removes every matching variable from the process environment; the names removed are returned (never a value).</summary>
    public static IReadOnlyList<string> RemoveFromProcess()
    {
        var removed = new List<string>();
        foreach (DictionaryEntry entry in Environment.GetEnvironmentVariables())
        {
            if (entry.Key is string name && IsSecretVariable(name))
            {
                Environment.SetEnvironmentVariable(name, null);
                removed.Add(name);
            }
        }

        return removed;
    }
}
