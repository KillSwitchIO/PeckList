using PeckList.Core.Configuration;

namespace PeckList.Core.Accounts;

/// <summary>Hashes and checks passwords (the server uses ASP.NET Core Identity's PBKDF2 hasher).</summary>
public interface IPasswordHasher
{
    string Hash(string password);

    /// <summary>Whether <paramref name="password"/> matches; <paramref name="rehash"/> is set when the hash should be upgraded.</summary>
    bool Verify(string hash, string password, out bool rehash);
}

public abstract record LoginResult
{
    public sealed record Success(Account Account) : LoginResult;

    /// <summary>Unknown user or wrong password (never says which).</summary>
    public sealed record Invalid : LoginResult;

    public sealed record Locked(DateTimeOffset Until) : LoginResult;
}

/// <summary>
/// A signed-in person giving their password again, before something that cannot be taken back.
/// Wrong ones count toward the same lockout as signing in, so a session in someone else's hands
/// cannot be used to guess it (security review of self-delete, Low 2).
/// </summary>
public abstract record PasswordCheck
{
    /// <summary>The account as it is now (its failed tries cleared).</summary>
    public sealed record Right(Account Account) : PasswordCheck;

    public sealed record Wrong : PasswordCheck;

    public sealed record Locked(DateTimeOffset Until) : PasswordCheck;
}

public enum PasswordChange
{
    Changed,
    WrongPassword,
    TooShort,
    TooLong,
    Unchanged,

    /// <summary>A demo account's password is the one the banner shows (PL-117).</summary>
    DemoAccount,

    /// <summary>Too many wrong passwords: locked like a sign-in (<see cref="Account.LockedUntil"/>).</summary>
    Locked,
}

/// <summary>Logins, lockout, password changes and the first admin (spec: Accounts &amp; Admin).</summary>
public sealed class AccountService(IAccountStore store, IPasswordHasher hasher, TimeProvider time)
{
    /// <summary>
    /// Told of every account as it is made, before anyone can look it up: the server writes its
    /// profile then (2026-12-24 review: written at the first request, its id could be taken first).
    /// </summary>
    public Func<Account, CancellationToken, Task>? Created { get; set; }

    private async Task CreateAsync(Account account, CancellationToken cancellation)
    {
        await store.CreateAsync(account, cancellation);
        if (Created is { } told) await told(account, cancellation);
    }

    public const string AdminUsername = "admin";
    public const int MinPasswordLength = 12;

    /// <summary>The longest password anyone can set from now on.</summary>
    public const int MaxNewPasswordLength = 64;

    /// <summary>
    /// The longest password worth checking, so one set before <see cref="MaxNewPasswordLength"/> still
    /// signs in; beyond it, hashing is only work for someone else's benefit (audit S17).
    /// </summary>
    public const int MaxTriedPasswordLength = 256;
    public const int MaxFailedLogins = 5;
    public static readonly TimeSpan LockoutTime = TimeSpan.FromMinutes(15);

    // Changes that could leave the server without an active super admin (turning off, deleting,
    // changing a role) run one at a time, so two at once cannot each count the other as the one
    // that stays (security review of self-delete, Low 3). The service is a singleton.
    private readonly SemaphoreSlim superAdminChanges = new(1, 1);

    private async Task<T> OneAtATimeAsync<T>(Func<Task<T>> change, CancellationToken cancellation)
    {
        await superAdminChanges.WaitAsync(cancellation);
        try
        {
            return await change();
        }
        finally
        {
            superAdminChanges.Release();
        }
    }

    /// <summary>Lowercase letters, digits, dots, dashes and underscores, up to 32, not starting or ending with a mark.</summary>
    public static bool IsValidUsername(string username) =>
        username.Length is > 0 and <= ExternalSignIn.MaxUsernameLength
        && ExternalSignIn.UsernameBase(new ExternalIdentity { Subject = "", Username = username }) == username;

    /// <summary>
    /// The pre-made accounts of a demo server (<c>DEMO_ACCOUNTS</c>): their passwords are public,
    /// so wrong guesses lock nobody out and nobody changes them.
    /// </summary>
    public IReadOnlySet<string> DemoUsernames { get; init; } = new HashSet<string>();

    private bool IsDemo(Account account) => DemoUsernames.Contains(account.Username.ToLowerInvariant());

    /// <summary>Verified against when the user does not exist, so timing does not reveal usernames.</summary>
    private readonly Lazy<string> decoy = new(() => hasher.Hash(Ids.NewPassword()));

    public async Task<LoginResult> LoginAsync(string username, string password, CancellationToken cancellation = default)
    {
        // Too long to check, or a username with a NUL, which none holds: never hashed, never looked up,
        // and the same answer whoever is named.
        if (password.Length > MaxTriedPasswordLength || username.Contains('\0')) return new LoginResult.Invalid();
        var account = await store.FindByUsernameAsync(username.Trim(), cancellation);
        if (account?.PasswordHash is null || account.Disabled)
        {
            hasher.Verify(decoy.Value, password, out _);
            return new LoginResult.Invalid();
        }
        var now = time.GetUtcNow();
        if (account.LockedUntil > now) return new LoginResult.Locked(account.LockedUntil.Value);

        if (!hasher.Verify(account.PasswordHash, password, out var rehash))
        {
            return await CountFailureAsync(account, now, cancellation) is { } until
                ? new LoginResult.Locked(until)
                : new LoginResult.Invalid();
        }
        var updated = account with
        {
            FailedLogins = 0,
            LockedUntil = null,
            PasswordHash = rehash ? hasher.Hash(password) : account.PasswordHash,
        };
        if (updated != account) await store.UpdateAsync(updated, cancellation);
        return new LoginResult.Success(updated);
    }

    /// <summary>
    /// A wrong password for the account, signing in or confirming: one more failed try, and at
    /// <see cref="MaxFailedLogins"/> it is locked for <see cref="LockoutTime"/>. Returns when the lock
    /// ends, or null. A demo account's password is public, so its wrong tries count for nothing.
    /// </summary>
    private async Task<DateTimeOffset?> CountFailureAsync(Account account, DateTimeOffset now, CancellationToken cancellation)
    {
        if (IsDemo(account)) return null;
        var failures = account.FailedLogins + 1;
        var locked = failures >= MaxFailedLogins;
        await store.UpdateAsync(account with
        {
            FailedLogins = locked ? 0 : failures,
            LockedUntil = locked ? now + LockoutTime : null,
        }, cancellation);
        return locked ? now + LockoutTime : null;
    }

    /// <summary>
    /// Whether <paramref name="current"/> is the account's password, for a signed-in person
    /// confirming it is them (deleting their account, changing or removing the password). Wrong
    /// ones count toward the sign-in lockout, and while it is locked nothing is checked, not even
    /// the right password. An account without a password is never right.
    /// </summary>
    public async Task<PasswordCheck> ConfirmPasswordAsync(Account account, string current, CancellationToken cancellation = default)
    {
        if (account.PasswordHash is null) return new PasswordCheck.Wrong();
        var now = time.GetUtcNow();
        if (account.LockedUntil > now) return new PasswordCheck.Locked(account.LockedUntil.Value);
        // Too long to check: never hashed, and not counted, as at sign-in.
        if (current.Length > MaxTriedPasswordLength) return new PasswordCheck.Wrong();
        if (!hasher.Verify(account.PasswordHash, current, out _))
        {
            return await CountFailureAsync(account, now, cancellation) is { } until
                ? new PasswordCheck.Locked(until)
                : new PasswordCheck.Wrong();
        }
        if (account.FailedLogins == 0 && account.LockedUntil is null) return new PasswordCheck.Right(account);
        var cleared = account with { FailedLogins = 0, LockedUntil = null };
        await store.UpdateAsync(cleared, cancellation);
        return new PasswordCheck.Right(cleared);
    }

    /// <summary>Change a password. Success gives a new security stamp, ending the account's other sessions.</summary>
    public async Task<(PasswordChange Result, Account? Account)> ChangePasswordAsync(
        string id, string current, string next, CancellationToken cancellation = default)
    {
        var found = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
        if (IsDemo(found)) return (PasswordChange.DemoAccount, null);
        Account account;
        switch (await ConfirmPasswordAsync(found, current, cancellation))
        {
            case PasswordCheck.Right right:
                account = right.Account;
                break;
            case PasswordCheck.Locked:
                return (PasswordChange.Locked, await store.FindByIdAsync(id, cancellation));
            default:
                return (PasswordChange.WrongPassword, null);
        }
        if (next.Length < MinPasswordLength) return (PasswordChange.TooShort, null);
        if (next.Length > MaxNewPasswordLength) return (PasswordChange.TooLong, null);
        if (next == current) return (PasswordChange.Unchanged, null);
        var updated = account with
        {
            PasswordHash = hasher.Hash(next),
            MustChangePassword = false,
            SecurityStamp = Ids.NewUlid(time),
        };
        await store.UpdateAsync(updated, cancellation);
        return (PasswordChange.Changed, updated);
    }

    /// <summary>
    /// Make sure the admin exists and can log in. Returns the password to show once when one was
    /// generated, else null. <paramref name="configuredPassword"/> (ADMIN_PASSWORD) is used instead
    /// of generating one, and needs no change on first login. With <paramref name="keepWithoutPassword"/>
    /// an admin that has no password stays that way: it has another way in, and doing without a password
    /// was its own choice.
    /// </summary>
    public async Task<string?> EnsureAdminAsync(string? configuredPassword, bool keepWithoutPassword, CancellationToken cancellation = default)
    {
        var password = keepWithoutPassword ? null : await EnsureAdminPasswordAsync(configuredPassword, cancellation);
        await EnsureSuperAdminAsync(cancellation);
        return password;
    }

    /// <inheritdoc cref="EnsureAdminAsync(string?, bool, CancellationToken)"/>
    public Task<string?> EnsureAdminAsync(string? configuredPassword, CancellationToken cancellation = default) =>
        EnsureAdminAsync(configuredPassword, keepWithoutPassword: false, cancellation);

    private async Task<string?> EnsureAdminPasswordAsync(string? configuredPassword, CancellationToken cancellation)
    {
        var admin = await store.FindByUsernameAsync(AdminUsername, cancellation);
        if (admin?.PasswordHash is not null) return null;
        // Removed on purpose: the name only comes back to rescue a server with no working super admin.
        if (admin is null && (await store.ListAsync(cancellation)).Any(IsActiveSuperAdmin)) return null;
        // Over the limit only stops a first start, with nothing to lose: a server in use would go down.
        // Past what can be checked, the account could never sign in, so it stops wherever it is used.
        if (configuredPassword?.Length > MaxTriedPasswordLength
            || (configuredPassword?.Length > MaxNewPasswordLength && admin is null && await store.CountAsync(cancellation) == 0))
        {
            throw new SettingsException($"ADMIN_PASSWORD must be {MinPasswordLength} to {MaxNewPasswordLength} characters");
        }
        var password = configuredPassword ?? Ids.NewPassword();
        if (admin is null)
        {
            await CreateAsync(NewAccount(AdminUsername, Role.SuperAdmin) with
            {
                PasswordHash = hasher.Hash(password),
                MustChangePassword = configuredPassword is null,
            }, cancellation);
        }
        else
        {
            // No way in at all, as when made while AUTH_MODE was none: give it a password now.
            await store.UpdateAsync(admin with
            {
                PasswordHash = hasher.Hash(password),
                MustChangePassword = configuredPassword is null,
                SecurityStamp = Ids.NewUlid(time),
            }, cancellation);
        }
        return configuredPassword is null ? password : null;
    }

    /// <summary>A deleted account in its grace period is disabled, so it does not count.</summary>
    private static bool IsActiveSuperAdmin(Account account) => account.Role == Role.SuperAdmin && !account.Disabled;

    /// <summary>The one account used when AUTH_MODE is none: the admin, made without a password if missing.</summary>
    public async Task<Account> EnsureOwnerAsync(CancellationToken cancellation = default)
    {
        var admin = await store.FindByUsernameAsync(AdminUsername, cancellation);
        if (admin is null) await CreateAsync(NewAccount(AdminUsername, Role.SuperAdmin), cancellation);
        await EnsureSuperAdminAsync(cancellation);
        return (await store.FindByUsernameAsync(AdminUsername, cancellation))!;
    }

    /// <summary>
    /// There is always an active super admin. Servers from before roles had only admins: the
    /// bootstrap admin (else the oldest admin) is promoted. An <c>admin</c> someone made a plain user
    /// comes after every admin (Y4), and is promoted only when there is none.
    /// </summary>
    public async Task EnsureSuperAdminAsync(CancellationToken cancellation = default)
    {
        var all = await store.ListAsync(cancellation);
        if (all.Any(IsActiveSuperAdmin)) return;
        // Not one in its delete grace period: it cannot sign in.
        var bootstrap = all.FirstOrDefault(account => account.Username == AdminUsername && !account.Disabled && account.DeletedAt is null);
        var pick = (bootstrap is { Role: not Role.User } ? bootstrap : null)
            ?? all.FirstOrDefault(account => account.Role == Role.Admin && !account.Disabled && account.DeletedAt is null)
            ?? bootstrap;
        // The server picked the role, not a provider's map: no lease.
        if (pick is not null) await store.UpdateAsync(pick with { Role = Role.SuperAdmin, RoleProvider = null, RoleRenewedAt = null }, cancellation);
    }

    /// <summary>
    /// Turn an account off or back on. Off: no sign-in by any means, and its sessions end; its data,
    /// shares and assignments stay.
    /// </summary>
    /// <exception cref="LastSuperAdminException">It is the last active super admin.</exception>
    public Task<Account> SetDisabledAsync(string id, bool disabled, CancellationToken cancellation = default) =>
        OneAtATimeAsync(async () =>
        {
            var account = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
            if (account.Disabled == disabled) return account;
            if (disabled) await EnsureNotLastSuperAdminAsync(account, cancellation);
            var updated = account with
            {
                Disabled = disabled,
                SecurityStamp = disabled ? Ids.NewUlid(time) : account.SecurityStamp,
                FailedLogins = 0,
                LockedUntil = null,
            };
            await store.UpdateAsync(updated, cancellation);
            return updated;
        }, cancellation);

    /// <summary>
    /// Delete an account (spec: Users, delete with grace period and restore): it is turned off at
    /// once, its sessions end, and it is removed for good when the grace period is over.
    /// </summary>
    /// <exception cref="LastSuperAdminException">It is the last active super admin.</exception>
    public Task<Account> DeleteAsync(string id, CancellationToken cancellation = default) =>
        OneAtATimeAsync(async () =>
        {
            var account = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
            if (account.DeletedAt is not null) return account;
            await EnsureNotLastSuperAdminAsync(account, cancellation);
            var updated = account with
            {
                DeletedAt = time.GetUtcNow(),
                Disabled = true,
                SecurityStamp = Ids.NewUlid(time),
            };
            await store.UpdateAsync(updated, cancellation);
            return updated;
        }, cancellation);

    /// <summary>Take back a deletion within the grace period: the account works again.</summary>
    public async Task<Account> RestoreAsync(string id, CancellationToken cancellation = default)
    {
        var account = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
        if (account.DeletedAt is null) return account;
        var updated = account with { DeletedAt = null, Disabled = false, FailedLogins = 0, LockedUntil = null };
        await store.UpdateAsync(updated, cancellation);
        return updated;
    }

    /// <summary>
    /// Give an account a role. Sessions continue; the new role applies from the next request.
    /// </summary>
    /// <exception cref="LastSuperAdminException">It is the last active super admin and would lose the role.</exception>
    /// <summary>A role set by hand: it is not leased, so a role a provider gave stops lapsing (S10 follow-up).</summary>
    public Task<Account> SetRoleAsync(string id, Role role, CancellationToken cancellation = default) =>
        OneAtATimeAsync(async () =>
        {
            var account = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
            if (account.Role == role && account.RoleProvider is null) return account;
            if (account.Role != role) await EnsureNotLastSuperAdminAsync(account, cancellation);
            var updated = account with { Role = role, RoleProvider = null, RoleRenewedAt = null };
            await store.UpdateAsync(updated, cancellation);
            return updated;
        }, cancellation);

    /// <summary>
    /// The role <paramref name="provider"/>'s <c>ROLE_MAP</c> gives at a sign-in at <paramref name="at"/>:
    /// above user it is leased to the provider and renewed now; plain user carries no lease.
    /// </summary>
    /// <exception cref="LastSuperAdminException">It would lower the last active super admin.</exception>
    public Task<Account> SetMappedRoleAsync(string id, Role role, string provider, DateTimeOffset at, CancellationToken cancellation = default) =>
        OneAtATimeAsync(async () =>
        {
            var account = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
            var updated = role > Role.User
                ? account with { Role = role, RoleProvider = provider, RoleRenewedAt = at }
                : account with { Role = role, RoleProvider = null, RoleRenewedAt = null };
            if (updated == account) return account;
            if (account.Role != role) await EnsureNotLastSuperAdminAsync(account, cancellation);
            await store.UpdateAsync(updated, cancellation);
            return updated;
        }, cancellation);

    /// <summary>
    /// Lower a leased role nobody renewed within <paramref name="renewDays"/> to user. The stored
    /// account is read again, so of two requests at once only one lowers it (<c>Lowered</c>).
    /// </summary>
    /// <exception cref="LastSuperAdminException">It is the last active super admin: the role stays.</exception>
    public Task<(Account Account, bool Lowered)> LapseRoleAsync(string id, DateTimeOffset now, int renewDays, CancellationToken cancellation = default) =>
        OneAtATimeAsync(async () =>
        {
            var account = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
            if (!RoleLease.Lapsed(account, now, renewDays)) return (account, false);
            await EnsureNotLastSuperAdminAsync(account, cancellation);
            var updated = account with { Role = Role.User, RoleProvider = null, RoleRenewedAt = null };
            await store.UpdateAsync(updated, cancellation);
            return (updated, true);
        }, cancellation);

    /// <summary>The server needs one active super admin: refuse to turn off, delete or demote the last.</summary>
    /// <exception cref="LastSuperAdminException">It is the last active super admin.</exception>
    private async Task EnsureNotLastSuperAdminAsync(Account account, CancellationToken cancellation)
    {
        if (await IsLastSuperAdminAsync(account, cancellation)) throw new LastSuperAdminException();
    }

    /// <summary>Whether the account is the last active super admin, the one the server cannot do without.</summary>
    public async Task<bool> IsLastSuperAdminAsync(Account account, CancellationToken cancellation = default)
    {
        if (account.Role != Role.SuperAdmin || account.Disabled) return false;
        return !(await store.ListAsync(cancellation))
            .Any(each => each.Id != account.Id && each.Role == Role.SuperAdmin && !each.Disabled);
    }

    /// <summary>
    /// The account's friend code, made on first use: 8 characters without look-alikes, shown as
    /// <c>7QM4-K2XP</c>. <paramref name="rotate"/> replaces it, so old links stop working.
    /// </summary>
    public async Task<string> FriendCodeAsync(string id, bool rotate = false, CancellationToken cancellation = default)
    {
        var account = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
        if (account.FriendCode is not null && !rotate) return account.FriendCode;
        const string alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
        for (var attempt = 0; ; attempt++)
        {
            var code = System.Security.Cryptography.RandomNumberGenerator.GetString(alphabet, 8);
            if (await store.FindByFriendCodeAsync(code, cancellation) is not null && attempt < 10) continue;
            await store.UpdateAsync(account with { FriendCode = code }, cancellation);
            return code;
        }
    }

    /// <summary>The account behind a friend code as typed or linked (any case, with or without the dash).</summary>
    public Task<Account?> FindByFriendCodeAsync(string code, CancellationToken cancellation = default) =>
        store.FindByFriendCodeAsync(code.Replace("-", "", StringComparison.Ordinal).Trim().ToUpperInvariant(), cancellation);

    /// <summary>A new account that logs in with <paramref name=password/> (admin UI, tests).</summary>
    /// <exception cref="DuplicateUsernameException">The username is taken.</exception>
    public async Task<Account> CreateUserAsync(
        string username, string password, Role role = Role.User, bool mustChangePassword = true, CancellationToken cancellation = default)
    {
        CheckLength(password);
        var account = NewAccount(username.Trim(), role) with
        {
            PasswordHash = hasher.Hash(password),
            MustChangePassword = mustChangePassword,
        };
        await CreateAsync(account, cancellation);
        return account with { Username = account.Username.ToLowerInvariant() };
    }

    /// <summary>
    /// A demo account as <c>DEMO_ACCOUNTS</c> has it: there, a plain user, enabled, signing in with
    /// <paramref name="password"/> and no change asked for. True when it had to be made.
    /// </summary>
    public async Task<bool> EnsureDemoAccountAsync(string username, string password, CancellationToken cancellation = default)
    {
        var account = await store.FindByUsernameAsync(username, cancellation);
        if (account is null)
        {
            // Not held to the limit for new passwords: it is the server's own setting, and nobody picks or changes it.
            await CreateAsync(NewAccount(username.Trim(), Role.User) with { PasswordHash = hasher.Hash(password), MustChangePassword = false }, cancellation);
            return true;
        }
        var samePassword = account.PasswordHash is not null && hasher.Verify(account.PasswordHash, password, out _);
        var updated = account with
        {
            PasswordHash = samePassword ? account.PasswordHash : hasher.Hash(password),
            Role = Role.User,
            MustChangePassword = false,
            Disabled = false,
            DeletedAt = null,
            FailedLogins = 0,
            LockedUntil = null,
            SecurityStamp = samePassword && account.Role == Role.User ? account.SecurityStamp : Ids.NewUlid(time),
        };
        if (updated != account) await store.UpdateAsync(updated, cancellation);
        return false;
    }

    private static void CheckLength(string password)
    {
        if (password.Length is < MinPasswordLength or > MaxNewPasswordLength)
        {
            throw new ArgumentException($"passwords need {MinPasswordLength} to {MaxNewPasswordLength} characters");
        }
    }

    /// <summary>An account that signs in through an identity provider only.</summary>
    /// <exception cref="DuplicateUsernameException">The username is taken.</exception>
    public async Task<Account> CreateWithoutPasswordAsync(string username, CancellationToken cancellation = default)
    {
        var account = NewAccount(username.Trim().ToLowerInvariant(), Role.User);
        await CreateAsync(account, cancellation);
        return account;
    }

    /// <summary>Give an account a new generated password it must change on login (CLI: admin reset-password).</summary>
    /// <exception cref="ArgumentException">The account is deleted (in its grace period): a password would not sign in.</exception>
    public async Task<string> ResetPasswordAsync(string username, CancellationToken cancellation = default)
    {
        var account = await store.FindByUsernameAsync(username, cancellation) ?? throw new KeyNotFoundException($"no user '{username}'");
        if (account.DeletedAt is { } deleted)
        {
            throw new ArgumentException(
                $"'{account.Username}' was deleted on {deleted:yyyy-MM-dd} and cannot sign in: restore it under Admin > Users first, or name another account");
        }
        return await SetPasswordAsync(account.Id, null, cancellation);
    }

    /// <summary>
    /// An admin sets a password (or has one generated) that must be changed at the next sign-in. The
    /// account is unlocked and its sessions end. Returns the password, to show once.
    /// </summary>
    /// <exception cref="ArgumentException">A typed password is too short or too long.</exception>
    public async Task<string> SetPasswordAsync(string id, string? password, CancellationToken cancellation = default)
    {
        if (password is not null) CheckLength(password);
        var account = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
        password ??= Ids.NewPassword();
        await store.UpdateAsync(account with
        {
            PasswordHash = hasher.Hash(password),
            MustChangePassword = true,
            FailedLogins = 0,
            LockedUntil = null,
            SecurityStamp = Ids.NewUlid(time),
        }, cancellation);
        return password;
    }

    /// <summary>
    /// A person sets a new password without the old one, through a reset link (PL-122). The account
    /// is unlocked and every session ends.
    /// </summary>
    public async Task<(PasswordChange Result, Account? Account)> ResetOwnPasswordAsync(
        string id, string next, CancellationToken cancellation = default)
    {
        var account = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
        if (IsDemo(account)) return (PasswordChange.DemoAccount, null);
        if (next.Length < MinPasswordLength) return (PasswordChange.TooShort, null);
        if (next.Length > MaxNewPasswordLength) return (PasswordChange.TooLong, null);
        var updated = account with
        {
            PasswordHash = hasher.Hash(next),
            MustChangePassword = false,
            FailedLogins = 0,
            LockedUntil = null,
            SecurityStamp = Ids.NewUlid(time),
        };
        await store.UpdateAsync(updated, cancellation);
        return (PasswordChange.Changed, updated);
    }

    /// <summary>
    /// Do without a password (PL-123), confirmed with the current one; the caller has made sure
    /// another way in remains. Other password sessions end.
    /// </summary>
    public async Task<(PasswordChange Result, Account? Account)> RemovePasswordAsync(
        string id, string current, CancellationToken cancellation = default)
    {
        var found = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
        if (IsDemo(found)) return (PasswordChange.DemoAccount, null);
        Account account;
        switch (await ConfirmPasswordAsync(found, current, cancellation))
        {
            case PasswordCheck.Right right:
                account = right.Account;
                break;
            case PasswordCheck.Locked:
                return (PasswordChange.Locked, await store.FindByIdAsync(id, cancellation));
            default:
                return (PasswordChange.WrongPassword, null);
        }
        var updated = account with { PasswordHash = null, MustChangePassword = false, SecurityStamp = Ids.NewUlid(time) };
        await store.UpdateAsync(updated, cancellation);
        return (PasswordChange.Changed, updated);
    }

    /// <summary>
    /// End every session of the account (a new stamp), for a way in that was taken away: sessions do
    /// not say which passkey made them, so all of them go.
    /// </summary>
    public Task<Account> EndSessionsAsync(string id, CancellationToken cancellation = default) =>
        OneAtATimeAsync(async () =>
        {
            var account = await store.FindByIdAsync(id, cancellation) ?? throw new KeyNotFoundException($"no account {id}");
            var updated = account with { SecurityStamp = Ids.NewUlid(time) };
            await store.UpdateAsync(updated, cancellation);
            return updated;
        }, cancellation);

    private Account NewAccount(string username, Role role) => new()
    {
        Id = Ids.NewUlid(time),
        Username = username,
        Role = role,
        SecurityStamp = Ids.NewUlid(time),
        CreatedAt = time.GetUtcNow(),
    };
}
