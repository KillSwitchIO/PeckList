using PeckList.Core.Backup;
using PeckList.Core.Configuration;
using PeckList.Core.Text;

namespace PeckList.Server;

/// <summary>
/// Restoring the whole server from the admin page (spec: Backup and restore). The chosen backup is
/// checked and parked next to the backups, the server restarts, and the restore runs at the start,
/// before anything is loaded from the database, so nothing in memory holds the old data.
/// </summary>
public sealed class PendingRestore(BackupService backup, ServerSettings settings, Audit.AuditLog audit, ILogger<PendingRestore> logger)
{
    private string File => Path.Combine(settings.SnapshotDir, "restore-pending.json");

    /// <summary>Check a backup and park it for the next start.</summary>
    /// <exception cref="BackupException">It is not a backup this server can restore.</exception>
    public async Task ParkAsync(Stream input, CancellationToken cancellation = default)
    {
        Directory.CreateDirectory(settings.SnapshotDir);
        var partial = File + ".partial";
        try
        {
            await using (var file = System.IO.File.Create(partial))
            {
                await input.CopyToAsync(file, cancellation);
            }
            await using (var check = System.IO.File.OpenRead(partial))
            {
                await BackupService.CheckAsync(check, cancellation);
            }
        }
        catch
        {
            // Whatever stopped it (not a backup, too large, the upload dropped, the disk filled):
            // the half-written copy is as large as the backup and nothing would ever remove it.
            System.IO.File.Delete(partial);
            throw;
        }
        System.IO.File.Move(partial, File, overwrite: true);
    }

    /// <summary>At start: restore a parked backup, if there is one.</summary>
    public async Task ApplyAsync(CancellationToken cancellation = default)
    {
        if (!System.IO.File.Exists(File)) return;
        await using (var input = System.IO.File.OpenRead(File))
        {
            var summary = await backup.ImportAsync(input, replace: true, cancellation);
            var restored = $"{Counted.Accounts(summary.Accounts)}, {Counted.Entities(summary.Entities)}";
            logger.LogWarning("Restored the server from a backup: {Restored}", restored);
            audit.RecordSystem("backup.server-restored", detail: restored);
        }
        System.IO.File.Delete(File);
    }
}
