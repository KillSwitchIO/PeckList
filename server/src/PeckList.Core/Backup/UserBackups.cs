using System.Globalization;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using PeckList.Core.Accounts;
using PeckList.Core.Sharing;
using PeckList.Core.Storage;
using PeckList.Core.Sync;

namespace PeckList.Core.Backup;

/// <summary>What a user restore did, for the admin to read.</summary>
public sealed record UserRestoreResult(string Username, bool Created, int Restored, int Removed, int Dropped);

/// <summary>
/// One person's data on its own (spec: Backup and restore): export it, or restore it from their own
/// backup or from a whole-server one. A restore is written like any server change with fresh
/// clocks, so it wins over what devices hold and every device converges by syncing; what they own
/// now and the backup lacks is deleted the same way. Links to people this server does not have are
/// dropped and counted.
/// </summary>
public sealed class UserBackups(
    IEntityStore entities,
    IAccountStore accounts,
    IIdentityStore identities,
    SyncService sync,
    ServerClock clock,
    TimeProvider time,
    IPasskeyStore? passkeys = null)
{
    public const string Format = "pecklist-user-backup";
    /// <summary>What person backups were called before the rename (PL-127); still read.</summary>
    public const string LegacyFormat = "punchlist-user-backup";
    public const int FormatVersion = 1;

    private static readonly JsonWriterOptions WriterOptions = new()
    {
        Indented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    /// <summary>The account (with its password hash), its linked identities and everything it owns.</summary>
    public async Task<int> ExportAsync(string userId, Stream output, string appVersion, CancellationToken cancellation = default)
    {
        var account = await accounts.FindByIdAsync(userId, cancellation) ?? throw new KeyNotFoundException($"no account {userId}");
        var root = new JsonObject
        {
            ["format"] = Format,
            ["formatVersion"] = FormatVersion,
            ["schemaVersion"] = WorkspaceSchema.CurrentVersion,
            ["app"] = new JsonObject { ["name"] = "pecklist", ["version"] = appVersion },
            ["exportedAt"] = time.GetUtcNow().ToString("O", CultureInfo.InvariantCulture),
            ["account"] = new JsonObject
            {
                ["id"] = account.Id,
                ["username"] = account.Username,
                ["passwordHash"] = account.PasswordHash,
                ["role"] = account.Role.Name(),
                ["createdAt"] = account.CreatedAt.ToString("O", CultureInfo.InvariantCulture),
                ["email"] = account.Email,
                ["emailVerifiedAt"] = account.EmailVerifiedAt?.ToString("O", CultureInfo.InvariantCulture),
            },
        };
        var links = new JsonArray();
        foreach (var identity in (await identities.ListAsync(cancellation)).Where(each => each.AccountId == userId))
        {
            links.Add(new JsonObject { ["provider"] = identity.Provider, ["subject"] = identity.Subject, ["email"] = identity.Email });
        }
        root["identities"] = links;
        // Passkeys (PL-123): their public keys, so a person who signs in only with one gets back in.
        var keys = new JsonArray();
        foreach (var passkey in passkeys is null ? [] : await passkeys.ListAsync(userId, cancellation))
        {
            keys.Add(new JsonObject
            {
                ["id"] = passkey.Id,
                ["name"] = passkey.Name,
                ["publicKey"] = passkey.PublicKey,
                ["signCount"] = passkey.SignCount,
                ["transports"] = passkey.Transports,
                ["backedUp"] = passkey.BackedUp,
                ["createdAt"] = passkey.CreatedAt.ToString("O", CultureInfo.InvariantCulture),
            });
        }
        root["passkeys"] = keys;
        var owned = new JsonArray();
        await foreach (var entity in entities.AllAsync(cancellation))
        {
            if (entity.OwnerId != userId) continue;
            owned.Add(new JsonObject { ["collection"] = entity.Collection, ["entity"] = entity.Doc.DeepClone() });
        }
        root["entities"] = owned;
        await using var json = new Utf8JsonWriter(output, WriterOptions);
        root.WriteTo(json);
        await json.FlushAsync(cancellation);
        return owned.Count;
    }

    /// <summary>
    /// Restore one person from a user backup, or from a server backup (then <paramref name="username"/>
    /// says who). Their account is made when missing, with its password hash and identity links;
    /// an existing one is kept as it is. Without <paramref name="mayRestoreAdmins"/> (a super admin,
    /// or the command line) only plain users come back: a new account is always a user, and an
    /// existing admin's data is refused.
    /// </summary>
    /// <exception cref="BackupException">The file cannot be used, or names someone else's account.</exception>
    /// <exception cref="RestoreRefusedException">The account is an admin's and <paramref name="mayRestoreAdmins"/> is false.</exception>
    public async Task<UserRestoreResult> RestoreAsync(
        Stream input, string? username, bool mayRestoreAdmins, CancellationToken cancellation = default)
    {
        var root = await BackupService.ParseAsync(input, cancellation);
        var schema = (int?)root["schemaVersion"];
        if (!WorkspaceSchema.Readable(schema))
        {
            throw new BackupException($"the backup holds schema {schema}; this server speaks {WorkspaceSchema.CurrentVersion}");
        }

        JsonObject accountNode;
        List<(string Collection, JsonObject Doc)> saved;
        JsonArray links;
        JsonArray keys;
        switch ((string?)root["format"])
        {
            case Format or LegacyFormat:
                accountNode = root["account"]?.AsObject() ?? throw new BackupException("the backup has no account");
                saved = Entities(root, owner: null);
                links = root["identities"] as JsonArray ?? [];
                keys = root["passkeys"] as JsonArray ?? [];
                break;
            case BackupService.Format or BackupService.LegacyFormat:
                if (string.IsNullOrWhiteSpace(username)) throw new BackupException("say whose data to restore from this server backup");
                accountNode = (root["accounts"] as JsonArray ?? [])
                    .OfType<JsonObject>()
                    .FirstOrDefault(each => string.Equals((string?)each["username"], username.Trim(), StringComparison.OrdinalIgnoreCase))
                    ?? throw new BackupException($"the backup has nobody named {username.Trim()}");
                var id = (string)accountNode["id"]!;
                saved = Entities(root, owner: id);
                links = new JsonArray((root["identities"] as JsonArray ?? [])
                    .OfType<JsonObject>()
                    .Where(each => (string?)each["accountId"] == id)
                    .Select(each => (JsonNode)each.DeepClone())
                    .ToArray());
                keys = new JsonArray((root["passkeys"] as JsonArray ?? [])
                    .OfType<JsonObject>()
                    .Where(each => (string?)each["accountId"] == id)
                    .Select(each => (JsonNode)each.DeepClone())
                    .ToArray());
                break;
            default:
                throw new BackupException("not a PeckList backup");
        }

        var userId = (string?)accountNode["id"] ?? throw new BackupException("the account has no id");
        var name = (string?)accountNode["username"] ?? throw new BackupException("the account has no username");
        var account = await accounts.FindByIdAsync(userId, cancellation);
        if (account is not null && account.Role != Role.User && !mayRestoreAdmins)
        {
            throw new RestoreRefusedException($"{account.Username} is an admin; only a super admin restores an admin's data");
        }
        var created = false;
        if (account is null)
        {
            if (await accounts.FindByUsernameAsync(name, cancellation) is not null)
            {
                throw new BackupException($"another account here is already named {name}");
            }
            await accounts.CreateAsync(new Account
            {
                Id = userId,
                Username = name,
                PasswordHash = (string?)accountNode["passwordHash"],
                // Never a super admin, and an admin only when a super admin restores them.
                Role = mayRestoreAdmins && Roles.TryParse((string?)accountNode["role"], out var role) && role != Role.SuperAdmin ? role : Role.User,
                SecurityStamp = Ids.NewUlid(time),
                CreatedAt = DateTimeOffset.TryParse((string?)accountNode["createdAt"], CultureInfo.InvariantCulture, DateTimeStyles.None, out var at) ? at : time.GetUtcNow(),
                Email = (string?)accountNode["email"],
                EmailVerifiedAt = DateTimeOffset.TryParse((string?)accountNode["emailVerifiedAt"], CultureInfo.InvariantCulture, DateTimeStyles.None, out var verified)
                    ? verified : null,
            }, cancellation);
            created = true;
            foreach (var link in links.OfType<JsonObject>())
            {
                var provider = (string?)link["provider"];
                var subject = (string?)link["subject"];
                if (provider is null || subject is null || await identities.FindAsync(provider, subject, cancellation) is not null) continue;
                var now = time.GetUtcNow();
                await identities.LinkAsync(new LinkedIdentity
                {
                    Provider = provider,
                    Subject = subject,
                    AccountId = userId,
                    Email = (string?)link["email"],
                    LinkedAt = now,
                    LastUsedAt = now,
                }, cancellation);
            }
            foreach (var key in passkeys is null ? [] : keys.OfType<JsonObject>())
            {
                if ((string?)key["id"] is not { } keyId || await passkeys!.FindAsync(keyId, cancellation) is not null) continue;
                await passkeys!.AddAsync(BackupService.ReadPasskey(key, userId), cancellation);
            }
        }

        var people = (await accounts.ListAsync(cancellation)).Select(each => each.Id).ToHashSet(StringComparer.Ordinal);
        var writes = new List<IncomingEntity>();
        var dropped = 0;
        var restoredIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (collection, doc) in saved)
        {
            var id = (string?)doc["id"];
            if (id is null) continue;
            // An id another person owns here is theirs: leave it.
            var existing = await entities.GetAsync(id, cancellation);
            if (existing is not null && existing.OwnerId != userId)
            {
                dropped++;
                continue;
            }
            if (!Keep(collection, doc, people))
            {
                dropped++;
                continue;
            }
            dropped += ForgetMissingAssignees(collection, doc, people);
            var stamp = clock.Next();
            var restored = Restamp(collection, doc, stamp);
            if (existing is not null) TakeOutNewerElements(collection, restored, existing.Doc, stamp);
            writes.Add(new IncomingEntity(collection, restored) { Owner = userId });
            restoredIds.Add(id);
        }
        // What they own now and the backup lacks goes, as a deletion every device hears of.
        var removed = 0;
        var removals = new HashSet<string>(StringComparer.Ordinal);
        await foreach (var entity in entities.AllAsync(cancellation))
        {
            if (entity.OwnerId != userId || restoredIds.Contains(entity.Id) || entity.Doc["deletedAt"] is not null) continue;
            writes.Add(new IncomingEntity(entity.Collection, ServerEntities.Tombstone(entity.Id, clock)));
            removals.Add(entity.Id);
            removed++;
        }
        // A backup is a file, and a file can be made by hand: what would put this person somewhere
        // that is not theirs (a place on someone else's list, a task or comment in it, a group) is
        // left out, looked at under the same gate as the write (2026-12-24 review).
        var refused = 0;
        if (writes.Count > 0)
        {
            await sync.WriteAsServerAsync(userId, index =>
            {
                var kept = Theirs(userId, writes, removals, index);
                refused = writes.Count - kept.Count;
                return kept;
            }, cancellation);
        }
        dropped += refused;
        // No file becomes theirs to download here (1.0): an admin may restore people, and a backup
        // made by hand could otherwise claim anyone's file, even one uploaded later. On this server
        // their holds outlive a removal, so a re-restore keeps them; elsewhere a file opens again
        // once it is attached from a device that has it.
        return new UserRestoreResult(name, created, restoredIds.Count - refused, removed, dropped);
    }

    private static List<(string, JsonObject)> Entities(JsonObject root, string? owner) =>
        (root["entities"] as JsonArray ?? [])
            .OfType<JsonObject>()
            .Where(item => owner is null || (string?)item["ownerId"] == owner)
            .Select(item => ((string?)item["collection"] ?? "", (item["entity"] as JsonObject)?.DeepClone().AsObject()))
            .Where(pair => pair.Item1.Length > 0 && pair.Item2 is not null)
            .Select(pair => (pair.Item1, pair.Item2!))
            .ToList();

    /// <summary>
    /// <paramref name="writes"/> without what reaches into someone else's things: a list or group
    /// stays whose it is, and a membership, task, section, comment or attachment goes only where
    /// this person may put one (their own lists and groups, in the backup or here; lists they edit
    /// here). Deletions and everything personal pass.
    /// </summary>
    private static List<IncomingEntity> Theirs(string userId, List<IncomingEntity> writes, HashSet<string> removals, SharingIndex index)
    {
        static string? Field(JsonObject doc, string name) => doc[name] is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;
        var coming = new Dictionary<string, IncomingEntity>(StringComparer.Ordinal);
        foreach (var write in writes) coming[write.Id] = write;
        var verdicts = new Dictionary<string, bool>(StringComparer.Ordinal);

        // Whose a list or group is does not change by a restore: theirs, or as it already stands here.
        bool KeepsOwner(IncomingEntity entity)
        {
            var owner = Field(entity.Doc, "ownerId");
            if (entity.Collection == "lists") owner ??= userId;
            return owner == userId || (index.DocOf(entity.Id) is { } now && Field(now, "ownerId") == owner);
        }
        bool OwnList(string? id) => id is not null
            && (coming.TryGetValue(id, out var list) ? list.Collection == "lists" && Allowed(list) : index.ListRole(userId, id) == "owner");
        bool EditsList(string? id) => OwnList(id) || (id is not null && !coming.ContainsKey(id) && index.ListRole(userId, id) == "editor");
        bool OwnGroup(string? id) => id is not null
            && (coming.TryGetValue(id, out var group)
                ? group.Collection == "groups" && Allowed(group) && Field(group.Doc, "ownerId") == userId
                : index.DocOf(id) is { } now && Field(now, "ownerId") == userId);
        bool EditsTask(string? id) => id is not null
            && (coming.TryGetValue(id, out var task) ? task.Collection == "tasks" && Allowed(task) : index.MayEdit(userId, id));
        bool Unchanged(IncomingEntity entity, params string[] fields) =>
            index.DocOf(entity.Id) is { } now && fields.All(field => JsonNode.DeepEquals(now[field], entity.Doc[field]));

        bool Decide(IncomingEntity entity)
        {
            var doc = entity.Doc;
            // Taking away what is theirs and the backup lacks reaches nowhere.
            if (removals.Contains(entity.Id)) return true;
            return entity.Collection switch
            {
                "lists" or "groups" => KeepsOwner(entity),
                "listMembers" => OwnList(Field(doc, "listId")),
                "tasks" or "sections" => Field(doc, "listId") is not { } listId || EditsList(listId) || Unchanged(entity, "listId"),
                "comments" or "attachments" => EditsTask(Field(doc, "taskId")) || Unchanged(entity, "taskId"),
                // In someone else's group only as they already are in it here.
                "groupMembers" => OwnGroup(Field(doc, "groupId")) || Unchanged(entity, "groupId", "userId", "state"),
                "users" => entity.Id == userId,
                "friendships" => Field(doc, "userA") == userId || Field(doc, "userB") == userId,
                _ => true,
            };
        }
        bool Allowed(IncomingEntity entity)
        {
            if (verdicts.TryGetValue(entity.Id, out var known)) return known;
            // Said no while it is being decided, so a task that names itself (or a loop) ends.
            verdicts[entity.Id] = false;
            return verdicts[entity.Id] = Decide(entity);
        }
        return writes.Where(Allowed).ToList();
    }

    /// <summary>Entities that only make sense with people this server has.</summary>
    private static bool Keep(string collection, JsonObject doc, HashSet<string> people)
    {
        string? Field(string name) => (string?)doc[name];
        bool Known(string? id) => id is null || people.Contains(id);
        return collection switch
        {
            "friendships" => Known(Field("userA")) && Known(Field("userB")),
            "groupMembers" => Known(Field("userId")),
            "listMembers" => Field("principal") is not { } principal || !principal.StartsWith("user:", StringComparison.Ordinal) || Known(principal[5..]),
            _ => true,
        };
    }

    /// <summary>Assignees who are not on this server come off the task. Returns how many.</summary>
    private static int ForgetMissingAssignees(string collection, JsonObject doc, HashSet<string> people)
    {
        if (collection != "tasks" || doc["assignees"] is not JsonObject assignees) return 0;
        var gone = assignees
            .Select(pair => pair.Key)
            .Where(key => (key.StartsWith("user:", StringComparison.Ordinal) && !people.Contains(key[5..]))
                || key.StartsWith("invite:", StringComparison.Ordinal))
            .ToList();
        foreach (var key in gone) assignees.Remove(key);
        return gone.Count;
    }

    /// <summary>
    /// Sets merge by element, so an element added since the backup would stay: mark it out.
    /// </summary>
    private static void TakeOutNewerElements(string collection, JsonObject restored, JsonObject current, string stamp)
    {
        foreach (var field in WorkspaceSchema.ElementSetFields(collection))
        {
            if (current[field] is not JsonObject now) continue;
            var then = restored[field] as JsonObject ?? new JsonObject();
            foreach (var (key, _) in now)
            {
                if (!then.ContainsKey(key)) then[key] = new JsonObject { ["in"] = false, ["hlc"] = stamp };
            }
            restored[field] = then;
        }
    }

    /// <summary>Every field (and every element of a set) stamped now, so the restored copy wins.</summary>
    private static JsonObject Restamp(string collection, JsonObject doc, string stamp)
    {
        var sets = WorkspaceSchema.ElementSetFields(collection);
        var clocks = new JsonObject();
        foreach (var (field, value) in doc)
        {
            if (field is "id" or "_hlc") continue;
            clocks[field] = stamp;
            if (sets.Contains(field) && value is JsonObject set)
            {
                foreach (var (_, item) in set)
                {
                    if (item is JsonObject element) element["hlc"] = stamp;
                }
            }
        }
        doc["_hlc"] = clocks;
        return doc;
    }
}
