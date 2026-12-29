namespace PeckList.Core.Backup;

/// <summary>
/// How much a compressed backup may unpack to. A real snapshot is JSON, which gzip packs ten to
/// twenty times smaller; a file made to fill the disk packs a thousand times smaller, so a few
/// megabytes uploaded became gigabytes written next to the backups. A hundred times the upload,
/// and never less than <see cref="Floor"/>, is far above any real backup and holds the cost of a
/// restore to what its sender uploaded.
/// </summary>
public static class UnpackLimit
{
    /// <summary>A small upload may still unpack to this much: tiny files of repeated test data pack very well.</summary>
    public const long Floor = 64L * 1024 * 1024;

    /// <summary>Unpacked bytes allowed for each compressed byte.</summary>
    public const int Ratio = 100;

    /// <summary>The most bytes a compressed upload of this size may unpack to.</summary>
    public static long For(long compressedBytes) =>
        compressedBytes > long.MaxValue / Ratio ? long.MaxValue : Math.Max(Floor, compressedBytes * Ratio);

    /// <summary>The stream, refusing to give more than <paramref name="limit"/> bytes.</summary>
    /// <remarks>Reading past the limit throws <see cref="BackupException"/>, which the restore routes answer as a bad backup.</remarks>
    public static Stream Hold(Stream unpacked, long limit) => new Held(unpacked, limit);

    private sealed class Held(Stream inner, long limit) : Stream
    {
        private long taken;

        public override bool CanRead => true;

        public override bool CanSeek => false;

        public override bool CanWrite => false;

        public override long Length => throw new NotSupportedException();

        public override long Position { get => taken; set => throw new NotSupportedException(); }

        public override int Read(byte[] buffer, int offset, int count) => Counted(inner.Read(buffer, offset, count));

        public override int Read(Span<byte> buffer) => Counted(inner.Read(buffer));

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            Counted(await inner.ReadAsync(buffer, cancellationToken));

        public override async Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            Counted(await inner.ReadAsync(buffer.AsMemory(offset, count), cancellationToken));

        public override void Flush()
        {
        }

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing) inner.Dispose();
            base.Dispose(disposing);
        }

        public override async ValueTask DisposeAsync()
        {
            await inner.DisposeAsync();
            await base.DisposeAsync();
        }

        private int Counted(int read)
        {
            taken += read;
            if (taken > limit)
            {
                throw new BackupException(
                    $"the compressed file unpacks to more than {limit / (1024 * 1024)} MB, over {Ratio} times its size; a backup does not");
            }
            return read;
        }
    }
}
