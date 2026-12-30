namespace PeckList.Core.Configuration;

/// <summary>
/// The settings that apply while the server runs (<see cref="SettingDefinition.Live"/>): a save on
/// the admin settings page takes effect at once instead of at the next restart. Everything else in
/// <see cref="Current"/> stays as the server started.
/// </summary>
public sealed class LiveSettings(ServerSettings start)
{
    private ServerSettings current = start;

    public ServerSettings Current => Volatile.Read(ref current);

    /// <summary>Take the live settings from <paramref name="next"/> (a full, checked read of every layer).</summary>
    public void Apply(ServerSettings next)
    {
        var before = Current;
        Volatile.Write(ref current, before with
        {
            Registration = next.Registration,
            LocalLoginDisabled = next.LocalLoginDisabled,
            Passkeys = next.Passkeys,
            PasskeyVerificationRequired = next.PasskeyVerificationRequired,
            AccountDeleteGraceDays = next.AccountDeleteGraceDays,
            RoleMapRenewDays = next.RoleMapRenewDays,
            AttachmentMaxMb = next.AttachmentMaxMb,
            AttachmentDailyMb = next.AttachmentDailyMb,
            SignUpRateLimit = next.SignUpRateLimit,
            UpdateCheck = next.UpdateCheck,
            ApiDocs = next.ApiDocs,
            CalendarSync = next.CalendarSync,
            CalendarSyncMinutes = next.CalendarSyncMinutes,
            CalendarCalDavPrivateNetwork = next.CalendarCalDavPrivateNetwork,
            CalendarGoogleClientId = next.CalendarGoogleClientId,
            CalendarGoogleClientSecret = next.CalendarGoogleClientSecret,
            Mcp = next.Mcp,
            Telemetry = next.Telemetry,
            CrashReports = next.CrashReports,
            TelemetryUrl = next.TelemetryUrl,
            Mail = next.Mail,
            SnapshotSchedule = next.SnapshotSchedule,
            SnapshotKeep = next.SnapshotKeep,
            SnapshotKeepWeekly = next.SnapshotKeepWeekly,
            AuditRetentionDays = next.AuditRetentionDays,
            AccessLogRetentionDays = next.AccessLogRetentionDays,
            AuditArchive = next.AuditArchive,
            Logging = next.Logging,
        });
    }
}
