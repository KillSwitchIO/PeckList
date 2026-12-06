using System.Data.Common;
using PeckList.Core.Accounts;
using PeckList.Core.Configuration;
using PeckList.Storage.Postgres;
using PeckList.Storage.Sql;
using PeckList.Storage.Sqlite;

namespace PeckList.Server;

/// <summary>
/// The settings the server started with: the layers they came from, the page values saved at that
/// moment (to tell when a restart is due), and why saved page values were set aside, if they were.
/// </summary>
public sealed record LoadedSettings(
    ServerSettings Settings,
    LayeredSettings Layers,
    bool InContainer,
    IReadOnlyDictionary<string, string> PageAtStart,
    string? PageProblem,
    IReadOnlyList<string>? PageLeftOut = null,
    bool TelemetryByDefault = true);

/// <summary>
/// Reads settings in two steps (spec: Server settings): environment and <c>CONFIG_FILE</c> first,
/// which say where the database is, then the values saved on the settings page. A saved value that
/// does not work never stops the server: it starts without that value (N5), or without the page
/// values when the problem names none of them, and says why.
/// </summary>
public static partial class SettingsLoader
{
    /// <summary>Page values in <c>server_secrets</c>: one row per setting.</summary>
    public const string PageKind = "setting";

    /// <summary>The key page secrets are encrypted with, made on first use.</summary>
    public const string KeyKind = "settings-key";

    /// <summary>Page secrets at rest: this prefix, then the cipher's own text.</summary>
    private const string PageSecret = "page:";

    /// <summary>Whether a saved page value is a secret (sealed with the settings key).</summary>
    public static bool IsPageSecret(string value) => value.StartsWith(PageSecret, StringComparison.Ordinal);

    /// <summary>Load with this build's own telemetry default (off for dev and edge builds).</summary>
    public static LoadedSettings Load(ISecretSource environment, bool inContainer) =>
        Load(environment, inContainer, ServerApp.TelemetryByDefault);

    public static LoadedSettings Load(ISecretSource environment, bool inContainer, bool telemetryByDefault)
    {
        var layers = LayeredSettings.FromEnvironment(environment);
        var bootstrap = ServerSettings.Read(layers, inContainer, telemetryByDefault);
        Dictionary<string, string> page;
        try
        {
            page = ReadPage(bootstrap, layers.Cipher);
        }
        catch (SettingsException error)
        {
            // The settings key needs CONFIG_KEY (or another one): start without the page values.
            return new LoadedSettings(bootstrap, layers, inContainer, new Dictionary<string, string>(), error.Message,
                TelemetryByDefault: telemetryByDefault);
        }
        if (page.Count == 0) return new LoadedSettings(bootstrap, layers, inContainer, page, null, TelemetryByDefault: telemetryByDefault);
        var withPage = layers.WithPage(page);
        try
        {
            return new LoadedSettings(ServerSettings.Read(withPage, inContainer, telemetryByDefault), withPage, inContainer, page, null,
                TelemetryByDefault: telemetryByDefault);
        }
        catch (SettingsException error)
        {
            // Leave out the saved values the problem names, and try again, a few rounds at most.
            var leftOut = new SortedSet<string>(StringComparer.Ordinal);
            var problem = error.Message;
            for (var round = 0; round < 5; round++)
            {
                var named = Named(problem, page.Keys).Where(key => !leftOut.Contains(key)).ToList();
                if (named.Count == 0) break;
                leftOut.UnionWith(named);
                var fewer = layers.WithPage(page.Where(pair => !leftOut.Contains(pair.Key)).ToDictionary(StringComparer.Ordinal));
                try
                {
                    return new LoadedSettings(ServerSettings.Read(fewer, inContainer, telemetryByDefault), fewer, inContainer, page,
                        $"Not used: {string.Join(", ", leftOut)}. {error.Message}", [.. leftOut], telemetryByDefault);
                }
                catch (SettingsException next)
                {
                    problem = next.Message;
                }
            }
            return new LoadedSettings(bootstrap, layers, inContainer, page, error.Message, TelemetryByDefault: telemetryByDefault);
        }
    }

    /// <summary>The saved settings a problem's text names (by their exact names).</summary>
    private static IEnumerable<string> Named(string problem, IEnumerable<string> saved)
    {
        var words = SettingName().Matches(problem).Select(match => match.Value).ToHashSet(StringComparer.Ordinal);
        return saved.Where(words.Contains);
    }

    [System.Text.RegularExpressions.GeneratedRegex(@"\b[A-Z][A-Z0-9_]*[A-Z0-9]\b")]
    private static partial System.Text.RegularExpressions.Regex SettingName();

    /// <summary>The page's saved values (secrets opened), or none when the database is not there yet.</summary>
    public static Dictionary<string, string> ReadPage(ServerSettings settings, ConfigCipher? configKey = null)
    {
        // Never create a SQLite file just to look: a first start makes it with its migrations.
        if (settings.DbProvider == DbProvider.Sqlite && !File.Exists(settings.DbPath)) return [];
        SqlDatabase database = settings.DbProvider == DbProvider.Postgres
            ? new PostgresDatabase(settings.DbConnectionString!)
            : new SqliteDatabase(settings.DbPath);
        try
        {
            return ReadPageAsync(new SqlSecretStore(database), configKey).GetAwaiter().GetResult();
        }
        catch (Exception error) when (error is DbException or InvalidOperationException or IOException)
        {
            return [];
        }
        finally
        {
            // Its own connection pool, used once: closed now rather than left idle until it times out.
            if (database is IAsyncDisposable disposable) disposable.DisposeAsync().AsTask().GetAwaiter().GetResult();
        }
    }

    public static async Task<Dictionary<string, string>> ReadPageAsync(
        ISecretStore secrets, ConfigCipher? configKey, CancellationToken cancellation = default)
    {
        var rows = await secrets.ListAsync(PageKind, cancellation);
        if (rows.Count == 0) return [];
        ConfigCipher? cipher = null;
        var page = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (name, value) in rows)
        {
            if (value.Length == 0) continue;
            if (IsPageSecret(value))
            {
                cipher ??= await PageCipherAsync(secrets, configKey, cancellation);
                page[name] = cipher.Decrypt(value[PageSecret.Length..], name);
            }
            else
            {
                page[name] = value;
            }
        }
        return page;
    }

    /// <summary>Save page values: a value per key, empty to clear it; secrets are encrypted.</summary>
    public static async Task SavePageAsync(
        ISecretStore secrets, IReadOnlyDictionary<string, string?> changes, Func<string, bool> isSecret, ConfigCipher? configKey,
        CancellationToken cancellation = default)
    {
        ConfigCipher? cipher = null;
        foreach (var (key, value) in changes)
        {
            var stored = value ?? "";
            if (stored.Length > 0 && isSecret(key) && !ConfigCipher.IsEncrypted(stored))
            {
                cipher ??= await PageCipherAsync(secrets, configKey, cancellation);
                stored = PageSecret + cipher.Encrypt(stored);
            }
            await secrets.PutAsync(PageKind, key, stored, cancellation);
        }
    }

    /// <summary>
    /// The key page secrets are encrypted with. It sits in the same table (and the same backup) as
    /// they do, so with <c>CONFIG_KEY</c> set it is kept wrapped with that (audit S8): a copy of the
    /// database alone then opens nothing. A key stored plain is wrapped once <c>CONFIG_KEY</c> is set.
    /// </summary>
    /// <exception cref="SettingsException">The key is wrapped and <c>CONFIG_KEY</c> is not set, or is another.</exception>
    internal static async Task<ConfigCipher> PageCipherAsync(ISecretStore secrets, ConfigCipher? configKey, CancellationToken cancellation)
    {
        const string Name = "the settings key";
        var existing = (await secrets.ListAsync(KeyKind, cancellation)).FirstOrDefault().Value;
        if (existing is not null)
        {
            if (ConfigCipher.IsEncrypted(existing))
            {
                if (configKey is null)
                {
                    throw new SettingsException("the settings page's secrets are locked with CONFIG_KEY, which is not set");
                }
                return ConfigCipher.FromText(configKey.Decrypt(existing, Name), Name);
            }
            if (configKey is not null) await secrets.PutAsync(KeyKind, "v1", configKey.Encrypt(existing), cancellation);
            return ConfigCipher.FromText(existing, Name);
        }
        var key = ConfigCipher.NewKeyText();
        await secrets.PutAsync(KeyKind, "v1", configKey is null ? key : configKey.Encrypt(key), cancellation);
        return ConfigCipher.FromText(key, Name);
    }
}
