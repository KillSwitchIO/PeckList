using System.Text;
using System.Text.Json.Nodes;
using PeckList.Core;
using PeckList.Core.Accounts;
using PeckList.Core.Backup;
using PeckList.Core.Storage;
using PeckList.Storage.Sql;

namespace PeckList.Storage.Tests;

/// <summary>Backups on real databases: export, import, and moving between SQLite and PostgreSQL.</summary>
public sealed class BackupTests(SqliteFiles files, PostgresServer postgres) : IClassFixture<SqliteFiles>, IClassFixture<PostgresServer>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private sealed class Clock : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(2026, 10, 21, 18, 0, 0, TimeSpan.Zero);
    }

    private static BackupService Backup(SqlDatabase database) =>
        new(database, new SqlEntityStore(database), new SqlAccountStore(database), new SqlServerGroupStore(database), new SqlIdentityStore(database), new SqlSecretStore(database), new Clock(),
            new SqlPasskeyStore(database), new SqlApiKeyStore(database), new SqlCredentialRevocationStore(database),
            new SqlFileHolderStore(database));

    private static ApiKey Key(string id, string user, int day) => new()
    {
        Id = id,
        UserId = user,
        Name = $"key {id}",
        SecretHash = new string((char)('a' + day), 64),
        Scopes = [ApiScopes.TasksRead, ApiScopes.TasksWrite],
        CreatedAt = new DateTimeOffset(2026, 10, 10 + day, 8, 0, 0, TimeSpan.Zero),
    };

    /// <summary>Two users, some tasks (one rewritten, one deleted), a group, a linked identity, a waiting sign-in, a secret, API keys.</summary>
    private static async Task FillAsync(SqlDatabase database)
    {
        var accounts = new SqlAccountStore(database);
        foreach (var (id, name) in new[] { ("01JBACCT000000000000000001", "ben"), ("01JBACCT000000000000000002", "sam") })
        {
            await accounts.CreateAsync(new Account
            {
                Id = id,
                Username = name,
                PasswordHash = $"hash-{name}",
                Role = name == "ben" ? Role.Admin : Role.User,
                SecurityStamp = $"stamp-{name}",
                LockedUntil = name == "sam" ? new DateTimeOffset(2026, 10, 21, 19, 0, 0, TimeSpan.Zero) : null,
                CreatedAt = new DateTimeOffset(2026, 10, 1, 8, 0, 0, TimeSpan.Zero),
            }, Token);
        }
        var store = new SqlEntityStore(database);
        IncomingEntity Task(string id, string title, string? deletedAt = null) => new("tasks", new JsonObject
        {
            ["id"] = id,
            ["title"] = title,
            ["notes"] = "Café ☕ \"quoted\"\nsecond line",
            ["tags"] = new JsonObject { ["G1"] = new JsonObject { ["in"] = true, ["hlc"] = "2026-10-21T10:00:00.000Z-0000-dev1" } },
            ["deletedAt"] = deletedAt,
            ["_hlc"] = new JsonObject { ["title"] = "2026-10-21T10:00:00.000Z-0000-dev1" },
        });
        JsonObject Take(StoredEntity? _, IncomingEntity incoming) => (JsonObject)incoming.Doc.DeepClone();
        await store.WriteAsync("01JBACCT000000000000000001", [Task("T1", "Mow"), Task("T2", "Rake")], Take, cancellation: Token);
        await store.WriteAsync("01JBACCT000000000000000002", [Task("T3", "Paint")], Take, cancellation: Token);
        await store.WriteAsync("01JBACCT000000000000000001", [Task("T1", "Mow again"), Task("T2", "Rake", "2026-10-21T11:00:00.000Z")], Take, cancellation: Token);
        await new SqlSecretStore(database).PutAsync("dataprotection", "key-1", "<key/>", Token);
        var groups = new SqlServerGroupStore(database);
        await groups.CreateAsync(new ServerGroup
        {
            Id = "01JBGRP0000000000000000001",
            Name = "Family",
            OfferedForSharing = true,
            CreatedAt = new DateTimeOffset(2026, 10, 2, 8, 0, 0, TimeSpan.Zero),
        }, Token);
        await groups.AddMembershipAsync(new("01JBGRP0000000000000000001", "01JBACCT000000000000000001", MembershipSource.Manual), Token);
        await groups.AddMembershipAsync(new("01JBGRP0000000000000000001", "01JBACCT000000000000000002", MembershipSource.Oidc("pocket")), Token);
        var identities = new SqlIdentityStore(database);
        await identities.LinkAsync(new LinkedIdentity
        {
            Provider = "pocket",
            Subject = "sub-sam",
            AccountId = "01JBACCT000000000000000002",
            Email = "sam@example.com",
            LinkedAt = new DateTimeOffset(2026, 10, 3, 8, 0, 0, TimeSpan.Zero),
            LastUsedAt = new DateTimeOffset(2026, 10, 4, 8, 0, 0, TimeSpan.Zero),
        }, Token);
        await identities.PutPendingAsync(new PendingSignIn
        {
            Provider = "pocket",
            Subject = "sub-kim",
            Username = "kim",
            Groups = ["family"],
            FirstSeen = new DateTimeOffset(2026, 10, 5, 8, 0, 0, TimeSpan.Zero),
            LastSeen = new DateTimeOffset(2026, 10, 5, 8, 0, 0, TimeSpan.Zero),
        }, Token);
        var keys = new SqlApiKeyStore(database);
        await keys.AddAsync(Key("K1", "01JBACCT000000000000000001", 0) with
        {
            ExpiresAt = new DateTimeOffset(2027, 1, 1, 0, 0, 0, TimeSpan.Zero),
            LastUsedAt = new DateTimeOffset(2026, 10, 20, 9, 30, 0, TimeSpan.Zero),
        }, Token);
        await keys.AddAsync(Key("K2", "01JBACCT000000000000000002", 1), Token);
        await keys.RevokeAsync("K2", new DateTimeOffset(2026, 10, 15, 8, 0, 0, TimeSpan.Zero), Token);
        var passkeys = new SqlPasskeyStore(database);
        foreach (var (id, account) in new[] { ("P1", "01JBACCT000000000000000001"), ("P2", "01JBACCT000000000000000002") })
        {
            await passkeys.AddAsync(new Passkey
            {
                Id = id,
                AccountId = account,
                Name = $"phone {id}",
                PublicKey = $"public-{id}",
                CreatedAt = new DateTimeOffset(2026, 10, 12, 8, 0, 0, TimeSpan.Zero),
            }, Token);
        }
    }

    private static async Task<string> ExportAsync(SqlDatabase database)
    {
        using var stream = new MemoryStream();
        await Backup(database).ExportAsync(stream, "0.1.0", Token);
        return Encoding.UTF8.GetString(stream.ToArray());
    }

    private static async Task<BackupSummary> ImportAsync(SqlDatabase database, string json, bool replace = false) =>
        await Backup(database).ImportAsync(new MemoryStream(Encoding.UTF8.GetBytes(json)), replace, Token);

    [Fact]
    public async Task A_replacing_restore_leaves_no_calendar_marks_or_history_behind()
    {
        // Security M3: the history holds task titles, and the marks task ids, of the database being replaced.
        foreach (var database in new[] { await files.NewDatabaseAsync(), await postgres.NewDatabaseAsync() })
        {
            var calendars = new PeckList.Storage.Sql.SqlCalendarStore(database);
            var now = DateTimeOffset.UtcNow;
            await calendars.SaveLinkAsync(new PeckList.Core.Calendars.CalendarLink("l1", "a1", "ben", "/cal/", "Personal", null, false, "sync", "tag", null, false,
                null, 0, null, null, null, null, 0, null), Token);
            await calendars.SaveMarksAsync("l1", [new PeckList.Core.Calendars.CalendarMark("l1", "task", "t1", "left_out", null, null, now)], [], Token);
            await calendars.AddHistoryAsync([new PeckList.Core.Calendars.CalendarHistoryEntry("h1", "h1", "ben", "l1", "run", "run", "{}", null, now)], Token);

            await database.WipeAsync(Token);

            Assert.Empty(await calendars.MarksAsync("l1", Token));
            Assert.Empty(await calendars.HistoryAsync("ben", null, null, 10, Token));
        }
    }

    [Fact]
    public async Task A_restore_gives_back_an_identical_database()
    {
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        var exported = await ExportAsync(source);

        var target = await files.NewDatabaseAsync();
        var summary = await ImportAsync(target, exported);
        Assert.Equal(new BackupSummary(2, 3, 5), summary);
        Assert.Equal(exported, await ExportAsync(target));

        // It keeps working: the next write continues after the restored cursor.
        var written = await new SqlEntityStore(target).WriteAsync("01JBACCT000000000000000002",
            [new IncomingEntity("tasks", new JsonObject { ["id"] = "T4", ["_hlc"] = new JsonObject() })],
            (_, incoming) => incoming.Doc, cancellation: Token);
        Assert.Equal(6, written.Single().Seq);
        var samSees = await new SqlEntityStore(target).ChangesAsync("01JBACCT000000000000000002", 0, 10, Token);
        Assert.Equal(["T3", "T4"], samSees.Entities.Select(each => each.Id));
    }

    [Fact]
    public async Task Moves_from_sqlite_to_postgres_and_back_unchanged()
    {
        var sqlite = await files.NewDatabaseAsync();
        await FillAsync(sqlite);
        var exported = await ExportAsync(sqlite);

        var pg = await postgres.NewDatabaseAsync();
        await ImportAsync(pg, exported);
        var fromPostgres = await ExportAsync(pg);
        // jsonb may reorder keys inside documents; the content is the same.
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(exported), JsonNode.Parse(fromPostgres)));

        var back = await files.NewDatabaseAsync();
        await ImportAsync(back, fromPostgres);
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(exported), JsonNode.Parse(await ExportAsync(back))));
    }

    [Fact]
    public async Task Templates_come_back_from_a_backup_on_either_database()
    {
        // A list template (PL-140): its tasks, a subtask and dates as days from the day it is used.
        var body = JsonNode.Parse("""
            {"name":"Camping","color":"#2e7d32","icon":"tent","tasks":[{"title":"Tent","due":{"inDays":1,"time":"09:00"},
             "subtasks":[{"title":"Pegs","due":{"inDays":0,"time":null},"subtasks":[]}]}]}
            """)!;
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        await new SqlEntityStore(source).WriteAsync("01JBACCT000000000000000001",
            [new IncomingEntity("templates", new JsonObject
            {
                ["id"] = "TP1", ["name"] = "Camping", ["kind"] = "list", ["order"] = "V", ["body"] = body.DeepClone(),
                ["deletedAt"] = null, ["_hlc"] = new JsonObject(),
            })],
            (_, incoming) => incoming.Doc, cancellation: Token);
        var exported = await ExportAsync(source);

        foreach (var target in new[] { await files.NewDatabaseAsync(), await postgres.NewDatabaseAsync() })
        {
            await ImportAsync(target, exported);
            var ben = await new SqlEntityStore(target).ChangesAsync("01JBACCT000000000000000001", 0, 50, Token);
            var template = Assert.Single(ben.Entities, each => each.Collection == "templates");
            Assert.Equal("TP1", template.Id);
            Assert.True(JsonNode.DeepEquals(body, template.Doc["body"]));
        }
    }

    [Fact]
    public async Task Imports_only_into_an_empty_database_unless_replacing()
    {
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        var exported = await ExportAsync(source);
        var error = await Assert.ThrowsAsync<BackupException>(() => ImportAsync(source, exported));
        Assert.Contains("--replace", error.Message);
        // A zone an app reported and a snooze are not in the backup, so replacing drops them with the rest.
        var push = new SqlPushStore(source, new Clock());
        await push.SetDeviceZoneAsync("01JBACCT000000000000000001", "Asia/Tokyo", Token);
        var due = DateTimeOffset.UnixEpoch.AddYears(60);
        await push.SnoozeAsync("01JBACCT000000000000000001", "01JBTASK000000000000000001", due, null, cancellation: Token);

        await ImportAsync(source, exported, replace: true);
        Assert.Equal(exported, await ExportAsync(source));
        Assert.Null(await push.DeviceZoneAsync("01JBACCT000000000000000001", Token));
        Assert.Empty(await push.SnoozesAsync(due.AddDays(-1), due.AddDays(1), cancellation: Token));
    }

    [Fact]
    public async Task API_keys_come_back_as_they_were_and_none_made_since_survive()
    {
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        var exported = await ExportAsync(source);
        // Only the hash of each secret is in the file, as the database keeps it.
        var listed = JsonNode.Parse(exported)!["apiKeys"]!.AsArray();
        Assert.Equal(["K1", "K2"], listed.Select(key => (string?)key!["id"]));
        Assert.Equal(new string('a', 64), (string?)listed[0]!["secretHash"]);

        // On a new server: the same keys, revoked still revoked, so a script's key keeps working.
        var target = await files.NewDatabaseAsync();
        await ImportAsync(target, exported);
        var moved = new SqlApiKeyStore(target);
        var k1 = await moved.FindAsync("K1", Token);
        Assert.Equal((new DateTimeOffset(2027, 1, 1, 0, 0, 0, TimeSpan.Zero), new DateTimeOffset(2026, 10, 20, 9, 30, 0, TimeSpan.Zero)), (k1!.ExpiresAt, k1.LastUsedAt));
        Assert.Equal([ApiScopes.TasksRead, ApiScopes.TasksWrite], k1.Scopes);
        Assert.NotNull((await moved.FindAsync("K2", Token))!.RevokedAt);

        // Restored in place: a key made after the backup, perhaps by whoever the restore is meant to
        // shut out, is gone, and one revoked since (it leaked, say) stays revoked, from when it was.
        var keys = new SqlApiKeyStore(source);
        await keys.AddAsync(Key("K3", "01JBACCT000000000000000001", 5), Token);
        var leaked = new DateTimeOffset(2026, 10, 21, 8, 0, 0, TimeSpan.Zero);
        await keys.RevokeAsync("K1", leaked, Token);
        await ImportAsync(source, exported, replace: true);
        Assert.Equal(["K1", "K2"], (await keys.AllAsync(Token)).Select(key => key.Id));
        Assert.Equal(leaked, (await keys.FindAsync("K1", Token))!.RevokedAt);
        // K2 was revoked in the backup already and keeps the backup's time.
        Assert.Equal(new DateTimeOffset(2026, 10, 15, 8, 0, 0, TimeSpan.Zero), (await keys.FindAsync("K2", Token))!.RevokedAt);
    }

    [Fact]
    public async Task A_passkey_removed_before_the_restore_stays_removed()
    {
        // A lost phone's passkey is removed after the backup; restoring the backup, after corruption
        // say, must not let that phone sign in again.
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        var exported = await ExportAsync(source);
        var passkeys = new SqlPasskeyStore(source);
        Assert.True(await passkeys.DeleteAsync("P1", Token));

        await ImportAsync(source, exported, replace: true);

        Assert.Equal(["P2"], (await passkeys.AllAsync(Token)).Select(each => each.Id));
    }

    [Fact]
    public async Task A_key_pruned_before_the_restore_stays_revoked()
    {
        // Revoked after the backup, then pruned a week later: its row is gone, the record is not.
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        var exported = await ExportAsync(source);
        var keys = new SqlApiKeyStore(source);
        var leaked = new DateTimeOffset(2026, 10, 21, 8, 0, 0, TimeSpan.Zero);
        await keys.RevokeAsync("K1", leaked, Token);
        await keys.PruneRevokedAsync(leaked.AddDays(30), Token);
        Assert.Null(await keys.FindAsync("K1", Token));

        await ImportAsync(source, exported, replace: true);

        Assert.Equal(leaked, (await keys.FindAsync("K1", Token))!.RevokedAt);
    }

    [Fact]
    public async Task Revocations_travel_in_the_backup_to_a_new_server()
    {
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        var older = await ExportAsync(source);
        var leaked = new DateTimeOffset(2026, 10, 21, 8, 0, 0, TimeSpan.Zero);
        await new SqlApiKeyStore(source).RevokeAsync("K1", leaked, Token);
        await new SqlApiKeyStore(source).PruneRevokedAsync(leaked.AddDays(30), Token);
        Assert.True(await new SqlPasskeyStore(source).DeleteAsync("P1", Token));
        var newer = await ExportAsync(source);
        // The newer backup lists what was taken away, though K1's row and P1 are no longer in it.
        var listed = JsonNode.Parse(newer)!["credentialRevocations"]!.AsArray()
            .Select(each => ((string?)each!["kind"], (string?)each["id"])).Order().ToList();
        Assert.Equal([("apiKey", "K1"), ("apiKey", "K2"), ("passkey", "P1")], listed);

        // Moved to a new server, which then has the older backup restored over it: still kept out.
        var target = await files.NewDatabaseAsync();
        await ImportAsync(target, newer);
        await ImportAsync(target, older, replace: true);
        Assert.Equal(leaked, (await new SqlApiKeyStore(target).FindAsync("K1", Token))!.RevokedAt);
        Assert.Equal(["P2"], (await new SqlPasskeyStore(target).AllAsync(Token)).Select(each => each.Id));
    }

    [Fact]
    public async Task Who_holds_which_file_travels_in_the_backup_and_an_older_one_counts_attachment_owners()
    {
        // 1.0: a restore gives back exactly who may download what. Sam's attachment names a file he
        // never uploaded, so he holds nothing; a backup from before the list counts every
        // attachment's owner, as the migration did.
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        IncomingEntity File(string id, string sha256) => new("attachments", new JsonObject
        {
            ["id"] = id,
            ["taskId"] = "T1",
            ["name"] = "plan.txt",
            ["size"] = 3,
            ["mime"] = "text/plain",
            ["sha256"] = sha256,
            ["deletedAt"] = null,
            ["_hlc"] = new JsonObject { ["name"] = "2026-10-21T10:00:00.000Z-0000-dev1" },
        });
        JsonObject Take(StoredEntity? _, IncomingEntity incoming) => (JsonObject)incoming.Doc.DeepClone();
        var entities = new SqlEntityStore(source);
        await entities.WriteAsync("01JBACCT000000000000000001", [File("F1", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")], Take, cancellation: Token);
        await entities.WriteAsync("01JBACCT000000000000000002", [File("F2", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")], Take, cancellation: Token);
        await new SqlFileHolderStore(source).AddAsync("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "01JBACCT000000000000000001", Token);
        var backup = await ExportAsync(source);

        var target = await files.NewDatabaseAsync();
        await ImportAsync(target, backup);
        Assert.Equal([("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "01JBACCT000000000000000001")], await new SqlFileHolderStore(target).AllAsync(Token));

        var older = JsonNode.Parse(backup)!.AsObject();
        older.Remove("fileHolders");
        await ImportAsync(target, older.ToJsonString(), replace: true);
        Assert.Equal([("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "01JBACCT000000000000000001"), ("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "01JBACCT000000000000000002")],
            await new SqlFileHolderStore(target).AllAsync(Token));
    }

    [Fact]
    public async Task A_backup_from_before_API_keys_restores_with_none()
    {
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        var old = JsonNode.Parse(await ExportAsync(source))!.AsObject();
        old.Remove("apiKeys");

        await ImportAsync(source, old.ToJsonString(), replace: true);
        Assert.Empty(await new SqlApiKeyStore(source).AllAsync(Token));
    }

    [Fact]
    public async Task Reads_backups_from_before_server_groups()
    {
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        var old = JsonNode.Parse(await ExportAsync(source))!.AsObject();
        old.Remove("serverGroups");
        old.Remove("groupMemberships");
        old.Remove("identities");
        old.Remove("pendingSignIns");

        var target = await files.NewDatabaseAsync();
        Assert.Equal(new BackupSummary(2, 3, 5), await ImportAsync(target, old.ToJsonString()));
        Assert.Empty(await new SqlServerGroupStore(target).ListAsync(Token));
    }

    [Theory]
    [InlineData("not json", "not a JSON file")]
    [InlineData("""{"format":"something-else"}""", "not a PeckList server backup")]
    [InlineData("""{"format":"punchlist-server-backup","formatVersion":9}""", "format 9 is not supported")]
    [InlineData("""{"format":"punchlist-server-backup","formatVersion":1,"schemaVersion":1}""", "holds schema 1")]
    public async Task Refuses_what_it_cannot_read(string json, string message)
    {
        var target = await files.NewDatabaseAsync();
        var error = await Assert.ThrowsAsync<BackupException>(() => ImportAsync(target, json));
        Assert.Contains(message, error.Message);
        Assert.True(await target.IsEmptyAsync(Token));
    }

    [Fact]
    public async Task The_export_says_what_it_is()
    {
        var source = await files.NewDatabaseAsync();
        await FillAsync(source);
        var root = JsonNode.Parse(await ExportAsync(source))!;
        Assert.Equal(BackupService.Format, (string?)root["format"]);
        Assert.Equal(WorkspaceSchema.CurrentVersion, (int?)root["schemaVersion"]);
        Assert.Equal("2026-10-21T18:00:00.0000000+00:00", (string?)root["exportedAt"]);
        Assert.Equal(["ben", "sam"], root["accounts"]!.AsArray().Select(account => (string?)account!["username"]));
        Assert.Equal(["T3", "T1", "T2"], root["entities"]!.AsArray().Select(entity => (string?)entity!["entity"]!["id"]));
    }
}
