using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using PeckList.Core;
using PeckList.Core.Accounts;
using PeckList.Core.Backup;
using PeckList.Core.Sync;

namespace PeckList.Server.Tests;

/// <summary>Admin > Backup & Data over HTTP: backups, exports, and restoring one person.</summary>
public sealed class BackupCenterTests(ServerFixture fixture) : IClassFixture<ServerFixture>
{
    private const string AdminPassword = "correct horse battery";
    private const string Password = "a long enough password";

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    /// <summary>A server with its own database and backup folder (tests run side by side).</summary>
    private WebApplicationFactory<Program> Server(string? db = null)
    {
        db ??= fixture.NewDbPath();
        return fixture.Factory(("ADMIN_PASSWORD", AdminPassword), ("DB_PATH", db), ("SNAPSHOT_SCHEDULE", "off"),
            ("SNAPSHOT_DIR", Path.ChangeExtension(db, ".backups")));
    }

    /// <summary>The session and one-time secret kinds a key-made export leaves out.</summary>
    private static readonly string[] SessionAndOneTimeKinds =
    [
        "dataprotection", "login-link", "impersonation", "app-handoff", "signup-invite",
        "password-reset", "email-confirm", "app-link", "passkey-enroll",
    ];

    /// <summary>
    /// A server with the admin signed in (and a bare session cookie of theirs for later), a row of
    /// each one-time kind, and a scheduled backup's folder of its own.
    /// </summary>
    private async Task<(WebApplicationFactory<Program> Server, HttpClient Admin, string Cookie)> ServerWithSecrets(string db)
    {
        var server = Server(db);
        var admin = await LogIn(server, "admin", AdminPassword);
        var bare = server.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false });
        var login = await bare.PostAsJsonAsync("/auth/login", new { username = "admin", password = AdminPassword }, Token);
        login.EnsureSuccessStatusCode();
        var cookie = Assert.Single(login.Headers.GetValues("Set-Cookie"), each => each.StartsWith("pecklist_session=", StringComparison.Ordinal)).Split(';')[0];
        var secrets = server.Services.GetRequiredService<ISecretStore>();
        foreach (var kind in SessionAndOneTimeKinds.Where(kind => kind != "dataprotection"))
        {
            await secrets.PutAsync(kind, $"test-{kind}", "unused", Token);
        }
        return (server, admin, cookie);
    }

    private static async Task<JsonObject> ExportWith(HttpClient client)
    {
        var export = await client.GetAsync("/api/admin/export", Token);
        Assert.Equal(HttpStatusCode.OK, export.StatusCode);
        return JsonNode.Parse(await export.Content.ReadAsStringAsync(Token))!.AsObject();
    }

    private static HashSet<string> KindsIn(JsonObject backup) =>
        [.. backup["secrets"]!.AsArray().Select(secret => (string)secret!["kind"]!)];

    /// <summary>Restores a whole-server backup at a restart; then whether the old cookie still signs in.</summary>
    private async Task<HttpStatusCode> CookieAfterRestore(string db, WebApplicationFactory<Program> server, HttpClient admin, string cookie, JsonObject backup)
    {
        using (server)
        {
            using var form = new MultipartFormDataContent { { new StringContent(backup.ToJsonString()), "file", "backup.json" } };
            Assert.Equal(HttpStatusCode.Accepted, (await admin.PostAsync("/api/admin/restore", form, Token)).StatusCode);
        }
        using var restarted = Server(db);
        var request = new HttpRequestMessage(HttpMethod.Get, "/auth/me");
        request.Headers.Add("Cookie", cookie);
        var client = restarted.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false });
        return (await client.SendAsync(request, Token)).StatusCode;
    }

    [Fact]
    public async Task An_export_made_signed_in_holds_every_secret_and_keeps_sessions_when_restored()
    {
        var db = fixture.NewDbPath();
        var (server, admin, cookie) = await ServerWithSecrets(db);

        var backup = await ExportWith(admin);

        Assert.Empty(SessionAndOneTimeKinds.Except(KindsIn(backup)));
        Assert.Equal(HttpStatusCode.OK, await CookieAfterRestore(db, server, admin, cookie, backup));
    }

    [Fact]
    public async Task A_passkey_removed_after_the_backup_stays_removed_when_it_is_restored()
    {
        // A lost phone: an admin removes its passkey, then the server is restored from an older backup.
        var db = fixture.NewDbPath();
        var server = Server(db);
        var admin = await LogIn(server, "admin", AdminPassword);
        var adminId = (await server.Services.GetRequiredService<IAccountStore>().FindByUsernameAsync("admin", Token))!.Id;
        var passkeys = server.Services.GetRequiredService<IPasskeyStore>();
        foreach (var id in new[] { "lost-phone", "laptop" })
        {
            await passkeys.AddAsync(new Passkey { Id = id, AccountId = adminId, Name = id, PublicKey = $"public-{id}", CreatedAt = DateTimeOffset.UtcNow }, Token);
        }
        var backup = await ExportWith(admin);
        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync($"/api/admin/users/{adminId}/passkeys/lost-phone", Token)).StatusCode);

        using (server)
        {
            using var form = new MultipartFormDataContent { { new StringContent(backup.ToJsonString()), "file", "backup.json" } };
            Assert.Equal(HttpStatusCode.Accepted, (await admin.PostAsync("/api/admin/restore", form, Token)).StatusCode);
        }
        using var restarted = Server(db);
        await LogIn(restarted, "admin", AdminPassword);
        Assert.Equal(["laptop"], (await restarted.Services.GetRequiredService<IPasskeyStore>().AllAsync(Token)).Select(each => each.Id));
    }

    [Fact]
    public async Task A_restore_keeps_the_backups_api_keys_drops_keys_made_since_and_keeps_revocations()
    {
        var db = fixture.NewDbPath();
        var server = Server(db);
        var admin = await LogIn(server, "admin", AdminPassword);
        async Task<Auth.ApiKeyAuth.CreatedKey> Make(string name)
        {
            var made = await admin.PostAsJsonAsync("/api/account/api-keys", new { name, scopes = new[] { ApiScopes.TasksRead } }, Token);
            made.EnsureSuccessStatusCode();
            return (await made.Content.ReadFromJsonAsync<Auth.ApiKeyAuth.CreatedKey>(Token))!;
        }
        var before = (await Make("Home Assistant")).Token;
        var leaked = await Make("Leaked later");
        var backup = await ExportWith(admin);
        // The file holds the key's hash, never the token.
        Assert.Equal(["Home Assistant", "Leaked later"], backup["apiKeys"]!.AsArray().Select(key => (string?)key!["name"]).Order());
        Assert.DoesNotContain(before, backup.ToJsonString());
        var since = (await Make("Made after the backup")).Token;
        // Revoked after the backup: it stays revoked when the backup comes back.
        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync($"/api/account/api-keys/{leaked.Key.Id}", Token)).StatusCode);

        using (server)
        {
            using var form = new MultipartFormDataContent { { new StringContent(backup.ToJsonString()), "file", "backup.json" } };
            Assert.Equal(HttpStatusCode.Accepted, (await admin.PostAsync("/api/admin/restore", form, Token)).StatusCode);
        }
        using var restarted = Server(db);
        async Task<HttpStatusCode> With(string token)
        {
            var client = restarted.CreateClient();
            client.DefaultRequestHeaders.Authorization = new("Bearer", token);
            return (await client.GetAsync("/api/v1/lists", Token)).StatusCode;
        }
        Assert.Equal(HttpStatusCode.OK, await With(before));
        Assert.Equal(HttpStatusCode.Unauthorized, await With(since));
        Assert.Equal(HttpStatusCode.Unauthorized, await With(leaked.Token));
    }

    [Fact]
    public async Task An_export_made_with_an_api_key_leaves_out_the_session_and_one_time_secrets()
    {
        var db = fixture.NewDbPath();
        var (server, admin, cookie) = await ServerWithSecrets(db);
        var made = await admin.PostAsJsonAsync("/api/account/api-keys", new { name = "Backups", scopes = new[] { ApiScopes.Admin } }, Token);
        made.EnsureSuccessStatusCode();
        var key = server.CreateClient();
        key.DefaultRequestHeaders.Authorization = new("Bearer", (await made.Content.ReadFromJsonAsync<Auth.ApiKeyAuth.CreatedKey>(Token))!.Token);

        var whole = await ExportWith(admin);
        var byKey = await ExportWith(key);

        Assert.Empty(KindsIn(byKey).Intersect(SessionAndOneTimeKinds));
        // Everything else is there as it is in an export made signed in.
        Assert.Equal(KindsIn(whole).Except(SessionAndOneTimeKinds).ToHashSet(), KindsIn(byKey));
        Assert.Equal(whole["accounts"]!.AsArray().Count, byKey["accounts"]!.AsArray().Count);
        // Restoring it signs everyone out: the keys that signed their sessions are gone.
        Assert.Equal(HttpStatusCode.Unauthorized, await CookieAfterRestore(db, server, admin, cookie, byKey));
    }

    [Fact]
    public async Task An_export_made_with_an_api_key_leaves_out_the_settings_passwords_but_keeps_the_plain_settings()
    {
        var db = fixture.NewDbPath();
        var (server, admin, _) = await ServerWithSecrets(db);
        var saved = await admin.PutAsJsonAsync("/api/admin/settings", new
        {
            values = new Dictionary<string, string?>
            {
                ["SMTP_PROVIDER"] = "gmail",
                ["SMTP_USER"] = "ben@gmail.com",
                ["SMTP_PASSWORD"] = "abcd efgh ijkl mnop",
            },
        }, Token);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var made = await admin.PostAsJsonAsync("/api/account/api-keys", new { name = "Backups", scopes = new[] { ApiScopes.Admin } }, Token);
        made.EnsureSuccessStatusCode();
        var key = server.CreateClient();
        key.DefaultRequestHeaders.Authorization = new("Bearer", (await made.Content.ReadFromJsonAsync<Auth.ApiKeyAuth.CreatedKey>(Token))!.Token);

        var whole = await ExportWith(admin);
        var byKey = await ExportWith(key);

        Assert.NotNull(Secret(whole, "settings-key"));
        Assert.StartsWith("page:", Secret(whole, "setting", "SMTP_PASSWORD"));
        Assert.Null(Secret(byKey, "settings-key"));
        Assert.Null(Secret(byKey, "setting", "SMTP_PASSWORD"));
        Assert.Equal("ben@gmail.com", Secret(byKey, "setting", "SMTP_USER"));
        Assert.Equal("gmail", Secret(byKey, "setting", "SMTP_PROVIDER"));

        // Restored, the saved settings keep the plain values and have no password until it is entered again.
        using (server)
        {
            using var form = new MultipartFormDataContent { { new StringContent(byKey.ToJsonString()), "file", "backup.json" } };
            Assert.Equal(HttpStatusCode.Accepted, (await admin.PostAsync("/api/admin/restore", form, Token)).StatusCode);
        }
        using var restarted = Server(db);
        await LogIn(restarted, "admin", AdminPassword);
        var page = await SettingsLoader.ReadPageAsync(restarted.Services.GetRequiredService<ISecretStore>(), null, Token);
        Assert.Equal("ben@gmail.com", page["SMTP_USER"]);
        Assert.False(page.ContainsKey("SMTP_PASSWORD"));
    }

    [Fact]
    public async Task A_compressed_upload_that_unpacks_far_past_its_size_is_refused_and_leaves_nothing_behind()
    {
        // A few kilobytes of gzip that unpack to more than the floor: 2 GB came from 9 MB on a real server.
        var db = fixture.NewDbPath();
        var (server, admin, _) = await ServerWithSecrets(db);
        using var _s = server;
        var packed = Gzip(new byte[UnpackLimit.Floor + 1024 * 1024]);
        Assert.True(packed.Length < 1024 * 1024);

        foreach (var route in new[] { "/api/admin/restore", "/api/admin/users/restore" })
        {
            using var form = new MultipartFormDataContent { { new ByteArrayContent(packed), "file", "backup.json.gz" } };
            var refused = await admin.PostAsync(route, form, Token);

            Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
            var problem = (await refused.Content.ReadFromJsonAsync<JsonObject>(Token))!;
            Assert.Equal("bad_backup", (string?)problem["error"]);
            Assert.Contains("unpacks to more than 64 MB", (string?)problem["message"]);
        }
        Assert.Empty(Directory.GetFiles(Path.ChangeExtension(db, ".backups"), "restore-pending*"));
    }

    [Fact]
    public async Task A_compressed_backup_is_still_restored()
    {
        var db = fixture.NewDbPath();
        var (server, admin, _) = await ServerWithSecrets(db);
        using var _s = server;
        var packed = Gzip(System.Text.Encoding.UTF8.GetBytes((await ExportWith(admin)).ToJsonString()));

        using var form = new MultipartFormDataContent { { new ByteArrayContent(packed), "file", "backup.json.gz" } };
        var started = await admin.PostAsync("/api/admin/restore", form, Token);

        Assert.Equal(HttpStatusCode.Accepted, started.StatusCode);
        Assert.True(File.Exists(Path.Combine(Path.ChangeExtension(db, ".backups"), "restore-pending.json")));
    }

    [Fact]
    public void The_unpack_limit_is_a_hundred_times_the_upload_and_never_under_the_floor()
    {
        Assert.Equal(UnpackLimit.Floor, UnpackLimit.For(0));
        Assert.Equal(UnpackLimit.Floor, UnpackLimit.For(1024));
        Assert.Equal(100L * 1024 * 1024 * 1024, UnpackLimit.For(1024L * 1024 * 1024));
        Assert.Equal(long.MaxValue, UnpackLimit.For(long.MaxValue));
    }

    private static byte[] Gzip(byte[] bytes)
    {
        using var packed = new MemoryStream();
        using (var gzip = new System.IO.Compression.GZipStream(packed, System.IO.Compression.CompressionLevel.Fastest))
        {
            gzip.Write(bytes);
        }
        return packed.ToArray();
    }

    /// <summary>A server secret's value in a backup file: the first of its kind, or the one with that name.</summary>
    private static string? Secret(JsonObject backup, string kind, string? name = null) =>
        (string?)backup["secrets"]!.AsArray()
            .FirstOrDefault(secret => (string?)secret!["kind"] == kind && (name is null || (string?)secret["name"] == name))?["value"];

    [Fact]
    public async Task A_key_cannot_download_a_snapshot_but_a_signed_in_super_admin_can()
    {
        var (server, admin, _) = await ServerWithSecrets(fixture.NewDbPath());
        using var _s = server;
        var made = await admin.PostAsJsonAsync("/api/account/api-keys", new { name = "Backups", scopes = new[] { ApiScopes.Admin } }, Token);
        made.EnsureSuccessStatusCode();
        var key = server.CreateClient();
        key.DefaultRequestHeaders.Authorization = new("Bearer", (await made.Content.ReadFromJsonAsync<Auth.ApiKeyAuth.CreatedKey>(Token))!.Token);
        // A key may still take one and see the list.
        var taken = await key.PostAsync("/api/admin/backups", null, Token);
        Assert.Equal(HttpStatusCode.OK, taken.StatusCode);
        var name = (string)(await taken.Content.ReadFromJsonAsync<JsonObject>(Token))!["name"]!;
        Assert.Equal(name, Assert.Single((await key.GetFromJsonAsync<BackupFile[]>("/api/admin/backups", Token))!).Name);

        var refused = await key.GetAsync($"/api/admin/backups/{name}", Token);

        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        var problem = (await refused.Content.ReadFromJsonAsync<JsonObject>(Token))!;
        Assert.Equal("not_with_a_key", (string?)problem["error"]);
        Assert.Contains("export", (string?)problem["message"]);
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync($"/api/admin/backups/{name}", Token)).StatusCode);
    }

    [Fact]
    public async Task A_key_cannot_restore_the_whole_server()
    {
        var db = fixture.NewDbPath();
        var (server, admin, _) = await ServerWithSecrets(db);
        using var _s = server;
        var made = await admin.PostAsJsonAsync("/api/account/api-keys", new { name = "Backups", scopes = new[] { ApiScopes.Admin } }, Token);
        made.EnsureSuccessStatusCode();
        var key = server.CreateClient();
        key.DefaultRequestHeaders.Authorization = new("Bearer", (await made.Content.ReadFromJsonAsync<Auth.ApiKeyAuth.CreatedKey>(Token))!.Token);
        var backup = await ExportWith(admin);
        var (_, samId) = await NewUser(server, "sam");

        using var form = new MultipartFormDataContent { { new StringContent(backup.ToJsonString()), "file", "backup.json" } };
        var refused = await key.PostAsync("/api/admin/restore", form, Token);

        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        Assert.Equal("not_with_a_key", (string?)(await refused.Content.ReadFromJsonAsync<JsonObject>(Token))!["error"]);
        // Nothing was parked, and no safety backup taken: the server still runs as it was.
        Assert.Empty((await admin.GetFromJsonAsync<BackupFile[]>("/api/admin/backups", Token))!);
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync("/auth/me", Token)).StatusCode);
        Assert.NotNull(await server.Services.GetRequiredService<IAccountStore>().FindByIdAsync(samId, Token));
    }

    private static async Task<string> EpochOf(HttpClient client)
    {
        var response = await client.PostAsJsonAsync("/api/sync", new { schemaVersion = WorkspaceSchema.CurrentVersion, cursor = (long?)null }, Token);
        return (await response.Content.ReadFromJsonAsync<SyncResponse>(Token))!.Epoch!;
    }

    private static async Task<HttpClient> LogIn(WebApplicationFactory<Program> server, string username, string password)
    {
        var client = server.CreateClient();
        (await client.PostAsJsonAsync("/auth/login", new { username, password }, Token)).EnsureSuccessStatusCode();
        return client;
    }

    private static async Task<(HttpClient Client, string Id)> NewUser(WebApplicationFactory<Program> server, string username)
    {
        var account = await server.Services.GetRequiredService<AccountService>()
            .CreateUserAsync(username, Password, mustChangePassword: false, cancellation: Token);
        return (await LogIn(server, username, Password), account.Id);
    }

    private static int clock;

    private static JsonObject Entity(string id, JsonObject fields)
    {
        var stamp = $"2026-10-22T10:{Interlocked.Increment(ref clock) / 60 % 60:D2}:{clock % 60:D2}.000Z-0000-dev1";
        fields["id"] = id;
        fields["deletedAt"] ??= null;
        var clocks = new JsonObject();
        foreach (var (field, _) in fields) if (field != "id") clocks[field] = stamp;
        fields["_hlc"] = clocks;
        return fields;
    }

    /// <summary>Push changes, then pull everything; what the device holds afterwards.</summary>
    private static async Task<Dictionary<string, JsonObject>> Sync(HttpClient client, params (string Collection, JsonObject Entity)[] changes)
    {
        var seen = new Dictionary<string, JsonObject>();
        long? cursor = null;
        var push = changes.Select(change => new { collection = change.Collection, entity = change.Entity }).ToArray();
        SyncResponse page;
        do
        {
            var response = await client.PostAsJsonAsync("/api/sync", new { schemaVersion = WorkspaceSchema.CurrentVersion, cursor, changes = push }, Token);
            response.EnsureSuccessStatusCode();
            page = (await response.Content.ReadFromJsonAsync<SyncResponse>(Token))!;
            foreach (var change in page.Changes) seen[(string)change.Entity["id"]!] = change.Entity;
            cursor = page.Cursor;
            push = [];
        } while (page.More);
        return seen;
    }

    private static (string, JsonObject) Task(string id, string list, string title) =>
        ("tasks", Entity(id, new JsonObject { ["listId"] = list, ["title"] = title, ["parentId"] = null, ["assignees"] = new JsonObject() }));

    /// <summary>A list template body (PL-140): Tent due the day after use at 9:00, with a Pegs subtask due on the day.</summary>
    private static JsonObject CampingBody(string tent = "Tent")
    {
        static JsonObject Task(string title, JsonObject? due, params JsonObject[] subtasks) => new()
        {
            ["title"] = title,
            ["notes"] = "",
            ["priority"] = 0,
            ["tags"] = new JsonArray(),
            ["start"] = null,
            ["end"] = null,
            ["due"] = due,
            ["reminders"] = new JsonArray(),
            ["recurrence"] = null,
            ["constantReminder"] = false,
            ["subtasks"] = new JsonArray(subtasks),
        };
        return new JsonObject
        {
            ["name"] = "Camping",
            ["color"] = "#2e7d32",
            ["icon"] = "tent",
            ["tasks"] = new JsonArray(Task(tent, new JsonObject { ["inDays"] = 1, ["time"] = "09:00" },
                Task("Pegs", new JsonObject { ["inDays"] = 0, ["time"] = null }))),
        };
    }

    private static (string, JsonObject) Template(string id, JsonObject body, string? deletedAt = null) =>
        ("templates", Entity(id, new JsonObject
        {
            ["name"] = "Camping",
            ["kind"] = "list",
            ["order"] = "V",
            ["body"] = body,
            ["uses"] = 0,
            ["deletedAt"] = deletedAt,
        }));

    /// <summary>
    /// 2026-12-24 review: a person's backup was written back as it stood, so a file made by hand
    /// could give its person a place on anyone's list (an admin restores people, and is not meant
    /// to reach a super admin's data that way). What points at someone else's list is left out.
    /// </summary>
    [Fact]
    public async Task A_person_backup_made_by_hand_gives_no_place_on_someone_elses_list()
    {
        using var server = Server();
        var boss = await LogIn(server, "admin", AdminPassword);
        await Sync(boss,
            ("lists", Entity("BL", new JsonObject { ["name"] = "Payroll", ["visibility"] = "private" })),
            Task("BT", "BL", "Raise for nobody"));
        var (sam, samId) = await NewUser(server, "sam");
        await Sync(sam, ("lists", Entity("L1", new JsonObject { ["name"] = "Chores", ["visibility"] = "shared" })), Task("T1", "L1", "Mow"));
        await server.Services.GetRequiredService<AccountService>().CreateUserAsync("ada", Password, Role.Admin, mustChangePassword: false, Token);
        var ada = await LogIn(server, "ada", Password);
        var backup = JsonNode.Parse(await ada.GetByteArrayAsync($"/api/admin/users/{samId}/export", Token))!.AsObject();
        void Add(string collection, JsonObject entity) =>
            backup["entities"]!.AsArray().Add(new JsonObject { ["ownerId"] = samId, ["collection"] = collection, ["entity"] = entity });
        Add("listMembers", Entity("MX", new JsonObject { ["listId"] = "BL", ["principal"] = $"user:{samId}", ["role"] = "owner" }));
        Add("tasks", Task("TX", "BL", "Planted").Item2);
        Add("comments", Entity("CX", new JsonObject { ["taskId"] = "BT", ["body"] = "Planted" }));

        var result = await Restore(ada, System.Text.Encoding.UTF8.GetBytes(backup.ToJsonString()));

        Assert.Equal(3, result.Dropped);
        var held = await Sync(sam);
        Assert.Equal("Mow", (string?)held["T1"]["title"]);
        Assert.DoesNotContain("BT", held.Keys);
        Assert.DoesNotContain("BL", held.Keys);
        var bosses = await Sync(boss);
        Assert.DoesNotContain("TX", bosses.Keys);
        Assert.DoesNotContain("CX", bosses.Keys);
        Assert.DoesNotContain("MX", bosses.Keys);
    }

    private static async Task<UserRestoreResult> Restore(HttpClient admin, byte[] file, string? username = null)
    {
        using var form = new MultipartFormDataContent { { new ByteArrayContent(file), "file", "backup.json" } };
        if (username is not null) form.Add(new StringContent(username), "username");
        var response = await admin.PostAsync("/api/admin/users/restore", form, Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<UserRestoreResult>(Token))!;
    }

    [Fact]
    public async Task Takes_lists_and_hands_out_backups_and_exports()
    {
        using var server = Server();
        var admin = await LogIn(server, "admin", AdminPassword);
        var taken = await admin.PostAsync("/api/admin/backups", null, Token);
        var name = (string)(await taken.Content.ReadFromJsonAsync<JsonObject>(Token))!["name"]!;
        var listed = await admin.GetFromJsonAsync<BackupFile[]>("/api/admin/backups", Token);
        Assert.Equal(name, Assert.Single(listed!).Name);
        Assert.True(listed![0].Size > 0);

        // Snapshots are written gzip-compressed and handed out as they are.
        Assert.EndsWith(".json.gz", name);
        var download = await admin.GetAsync($"/api/admin/backups/{name}", Token);
        Assert.Equal("application/gzip", download.Content.Headers.ContentType!.MediaType);
        await using (var unpacked = new System.IO.Compression.GZipStream(await download.Content.ReadAsStreamAsync(Token),
            System.IO.Compression.CompressionMode.Decompress))
        {
            Assert.Contains(BackupService.Format, await new StreamReader(unpacked).ReadToEndAsync(Token));
        }
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync("/api/admin/backups/..%2Fpunchlist.db", Token)).StatusCode);

        var export = await admin.GetAsync("/api/admin/export", Token);
        Assert.StartsWith("attachment; filename=\"pecklist-", export.Content.Headers.ContentDisposition!.ToString());
        Assert.Contains(BackupService.Format, await export.Content.ReadAsStringAsync(Token));
    }

    [Fact]
    public async Task Restoring_someone_brings_back_their_data_as_it_was_on_every_device()
    {
        using var server = Server();
        var admin = await LogIn(server, "admin", AdminPassword);
        var (sam, samId) = await NewUser(server, "sam");
        await Sync(sam, ("lists", Entity("L1", new JsonObject { ["name"] = "Chores", ["visibility"] = "private" })), Task("T1", "L1", "Mow"));
        var backup = await (await admin.GetAsync($"/api/admin/users/{samId}/export", Token)).Content.ReadAsByteArrayAsync(Token);
        Assert.Contains(UserBackups.Format, System.Text.Encoding.UTF8.GetString(backup));

        // Later: Sam's phone renames the task and adds another.
        var phone = await LogIn(server, "sam", Password);
        await Sync(phone, Task("T1", "L1", "Mow the lawn, badly"), Task("T2", "L1", "Oops"));

        var result = await Restore(admin, backup);
        Assert.Equal(("sam", false, 1), (result.Username, result.Created, result.Removed));
        var after = await Sync(phone);
        Assert.Equal("Mow", (string?)after["T1"]["title"]);
        Assert.NotNull(after["T2"]["deletedAt"]);
        // A safety backup was taken first.
        Assert.NotEmpty((await admin.GetFromJsonAsync<BackupFile[]>("/api/admin/backups", Token))!);
    }

    [Fact]
    public async Task Restoring_someone_brings_back_their_templates_as_they_were()
    {
        using var server = Server();
        var admin = await LogIn(server, "admin", AdminPassword);
        var (sam, samId) = await NewUser(server, "sam");
        await Sync(sam, Template("TP1", CampingBody()));
        var backup = await (await admin.GetAsync($"/api/admin/users/{samId}/export", Token)).Content.ReadAsByteArrayAsync(Token);
        var saved = JsonNode.Parse(backup)!["entities"]!.AsArray().Single(each => (string)each!["collection"]! == "templates")!;
        Assert.True(JsonNode.DeepEquals(CampingBody(), saved["entity"]!["body"]));

        // Later: Sam's phone edits the template, then deletes it.
        var phone = await LogIn(server, "sam", Password);
        await Sync(phone, Template("TP1", CampingBody("Big tent"), "2026-10-23T08:00:00.000Z"));

        var result = await Restore(admin, backup);
        Assert.Equal(("sam", false), (result.Username, result.Created));
        var after = await Sync(phone);
        Assert.Null((string?)after["TP1"]["deletedAt"]);
        Assert.True(JsonNode.DeepEquals(CampingBody(), after["TP1"]["body"]));
    }

    [Fact]
    public async Task A_whole_server_backup_carries_templates_to_a_new_server()
    {
        byte[] whole;
        using (var old = Server())
        {
            var admin = await LogIn(old, "admin", AdminPassword);
            var (sam, _) = await NewUser(old, "sam");
            await Sync(sam, Template("TP1", CampingBody()));
            whole = await (await admin.GetAsync("/api/admin/export", Token)).Content.ReadAsByteArrayAsync(Token);
        }

        // The whole server restored at a restart: Sam signs in and has the template.
        var db = fixture.NewDbPath();
        using (var fresh = Server(db))
        {
            var admin = await LogIn(fresh, "admin", AdminPassword);
            using var form = new MultipartFormDataContent { { new ByteArrayContent(whole), "file", "backup.json" } };
            Assert.Equal(HttpStatusCode.Accepted, (await admin.PostAsync("/api/admin/restore", form, Token)).StatusCode);
        }
        using (var restarted = Server(db))
        {
            var held = await Sync(await LogIn(restarted, "sam", Password));
            Assert.True(JsonNode.DeepEquals(CampingBody(), held["TP1"]["body"]));
        }

        // Or just Sam, moved to another server from the same file.
        using var other = Server();
        var otherAdmin = await LogIn(other, "admin", AdminPassword);
        Assert.True((await Restore(otherAdmin, whole, "sam")).Created);
        var moved = await Sync(await LogIn(other, "sam", Password));
        Assert.True(JsonNode.DeepEquals(CampingBody(), moved["TP1"]["body"]));
    }

    [Fact]
    public async Task Someone_moves_to_another_server_from_a_whole_server_backup()
    {
        byte[] whole;
        using (var old = Server())
        {
            var admin = await LogIn(old, "admin", AdminPassword);
            var (sam, samId) = await NewUser(old, "sam");
            var (_, kimId) = await NewUser(old, "kim");
            await old.BefriendAsync(samId, kimId);
            await Sync(sam,
                ("lists", Entity("L1", new JsonObject { ["name"] = "Chores", ["visibility"] = "shared" })),
                ("listMembers", Entity("M1", new JsonObject { ["listId"] = "L1", ["principal"] = $"user:{kimId}", ["role"] = "editor" })),
                Task("T1", "L1", "Mow"));
            whole = await (await admin.GetAsync("/api/admin/export", Token)).Content.ReadAsByteArrayAsync(Token);
        }
        using var fresh = Server();
        var newAdmin = await LogIn(fresh, "admin", AdminPassword);
        using (var missing = new MultipartFormDataContent { { new ByteArrayContent(whole), "file", "all.json" } })
        {
            var refused = await newAdmin.PostAsync("/api/admin/users/restore", missing, Token);
            Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        }
        var result = await Restore(newAdmin, whole, "Sam");
        // Kim is not on this server: the share with Kim and their friendship are left out.
        Assert.Equal(("sam", true, 2), (result.Username, result.Created, result.Dropped));

        // Same password, same data.
        var sam2 = await LogIn(fresh, "sam", Password);
        var held = await Sync(sam2);
        Assert.Equal("Mow", (string?)held["T1"]["title"]);
        Assert.DoesNotContain("M1", held.Keys);
    }

    [Fact]
    public async Task A_downloaded_snapshot_uploads_back_as_it_was()
    {
        byte[] snapshot;
        using (var old = Server())
        {
            var admin = await LogIn(old, "admin", AdminPassword);
            var (sam, _) = await NewUser(old, "sam");
            await Sync(sam, ("lists", Entity("L1", new JsonObject { ["name"] = "Chores", ["visibility"] = "private" })), Task("T1", "L1", "Mow"));
            var taken = await admin.PostAsync("/api/admin/backups", null, Token);
            var name = (string)(await taken.Content.ReadFromJsonAsync<JsonObject>(Token))!["name"]!;
            snapshot = await (await admin.GetAsync($"/api/admin/backups/{name}", Token)).Content.ReadAsByteArrayAsync(Token);
        }
        Assert.Equal([0x1f, 0x8b], snapshot[..2]);
        using var fresh = Server();
        var newAdmin = await LogIn(fresh, "admin", AdminPassword);
        var result = await Restore(newAdmin, snapshot, "sam");
        Assert.Equal(("sam", true), (result.Username, result.Created));
        var held = await Sync(await LogIn(fresh, "sam", Password));
        Assert.Equal("Mow", (string?)held["T1"]["title"]);
    }

    /// <summary>
    /// QA pass 5: names had one-second resolution, so a restore's safety backup taken in the same
    /// second as the backup it restored from replaced that file. Now the second one gets -2.
    /// </summary>
    [Fact]
    public async Task Two_backups_in_the_same_second_both_keep_their_file()
    {
        var db = fixture.NewDbPath();
        using var server = Server(db);
        _ = server.CreateClient();
        var folder = Path.ChangeExtension(db, ".same-second");
        var snapshots = new Snapshots(server.Services.GetRequiredService<BackupService>(), folder, () => 7,
            new ManualTime(new DateTimeOffset(2026, 11, 12, 10, 2, 3, TimeSpan.Zero)));

        var first = await snapshots.TakeAsync("test", Token);
        var bytes = await File.ReadAllBytesAsync(first, Token);
        var second = await snapshots.TakeAsync("test", Token);
        var third = await snapshots.TakeAsync("test", Token);

        Assert.Equal("pecklist-20261112-100203.json.gz", Path.GetFileName(first));
        Assert.Equal("pecklist-20261112-100203-2.json.gz", Path.GetFileName(second));
        Assert.Equal("pecklist-20261112-100203-3.json.gz", Path.GetFileName(third));
        Assert.Equal(bytes, await File.ReadAllBytesAsync(first, Token));
        // Newest first, the later ones of a second before the earlier.
        Assert.Equal([third, second, first], snapshots.List().Select(each => each.Path));
        Assert.Empty(Directory.GetFiles(folder, "*.partial"));
    }

    /// <summary>Dev 2's review: two at once (a manual one and the schedule) each get a file of their own.</summary>
    [Fact]
    public async Task Two_backups_at_once_both_finish_with_files_of_their_own()
    {
        var db = fixture.NewDbPath();
        using var server = Server(db);
        _ = server.CreateClient();
        var folder = Path.ChangeExtension(db, ".at-once");
        var snapshots = new Snapshots(server.Services.GetRequiredService<BackupService>(), folder, () => 7,
            new ManualTime(new DateTimeOffset(2026, 11, 12, 10, 2, 3, TimeSpan.Zero)));

        var both = await System.Threading.Tasks.Task.WhenAll(
            System.Threading.Tasks.Task.Run(() => snapshots.TakeAsync("test", Token), Token),
            System.Threading.Tasks.Task.Run(() => snapshots.TakeAsync("test", Token), Token));

        Assert.NotEqual(both[0], both[1]);
        Assert.All(both, path => Assert.True(File.Exists(path)));
        Assert.Equal(2, snapshots.List().Count);
    }

    /// <summary>
    /// Dev 2's review: pruning cleared every .partial, including one another snapshot (the CLI's,
    /// say) was writing. Only an old one is a leftover; and a restore's safety backup prunes nothing,
    /// so it cannot delete the backup being restored from.
    /// </summary>
    [Fact]
    public async Task Pruning_leaves_partials_being_written_and_safety_backups_prune_nothing()
    {
        var db = fixture.NewDbPath();
        using var server = Server(db);
        _ = server.CreateClient();
        var folder = Path.ChangeExtension(db, ".partials");
        var time = new ManualTime(new DateTimeOffset(2026, 11, 12, 10, 2, 3, TimeSpan.Zero));
        var snapshots = new Snapshots(server.Services.GetRequiredService<BackupService>(), folder, () => 1, time);
        var oldest = await snapshots.TakeAsync("test", Token);
        var writing = Path.Combine(folder, "pecklist-20261112-100500.json.gz.partial");
        var leftover = Path.Combine(folder, "pecklist-20261111-100500.json.gz.partial");
        await File.WriteAllTextAsync(writing, "x", Token);
        await File.WriteAllTextAsync(leftover, "x", Token);
        File.SetLastWriteTimeUtc(leftover, DateTime.UtcNow.AddHours(-2));

        time.Now += TimeSpan.FromMinutes(1);
        var safety = await snapshots.TakeAsync("test", prune: false, Token);
        Assert.True(File.Exists(oldest));
        Assert.True(File.Exists(leftover));

        time.Now += TimeSpan.FromMinutes(1);
        var next = await snapshots.TakeAsync("test", Token);
        Assert.Equal([next], snapshots.List().Select(each => each.Path));
        Assert.False(File.Exists(safety));
        Assert.True(File.Exists(writing));
        Assert.False(File.Exists(leftover));
    }

    [Fact]
    public async Task The_whole_server_comes_back_from_a_backup_at_a_restart_and_devices_start_over()
    {
        var db = fixture.NewDbPath();
        string name, before;
        using (var server = Server(db))
        {
            var admin = await LogIn(server, "admin", AdminPassword);
            var (sam, _) = await NewUser(server, "sam");
            await Sync(sam, ("lists", Entity("L1", new JsonObject { ["name"] = "Chores", ["visibility"] = "private" })), Task("T1", "L1", "Mow"));
            before = await EpochOf(sam);
            Assert.Equal(before, await EpochOf(sam));
            name = (string)(await (await admin.PostAsync("/api/admin/backups", null, Token)).Content.ReadFromJsonAsync<JsonObject>(Token))!["name"]!;
            // After the backup: a task the restore will take away.
            await Sync(sam, Task("T2", "L1", "After the backup"));

            using var bad = new MultipartFormDataContent { { new ByteArrayContent("{}"u8.ToArray()), "file", "x.json" } };
            Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync("/api/admin/restore", bad, Token)).StatusCode);
            using var form = new MultipartFormDataContent { { new StringContent(name), "backup" } };
            Assert.Equal(HttpStatusCode.Accepted, (await admin.PostAsync("/api/admin/restore", form, Token)).StatusCode);
        }
        using var restarted = Server(db);
        var samAgain = await LogIn(restarted, "sam", Password);
        var held = await Sync(samAgain);
        Assert.Equal("Mow", (string?)held["T1"]["title"]);
        Assert.DoesNotContain("T2", held.Keys);
        Assert.NotEqual(before, await EpochOf(samAgain));
    }
}
