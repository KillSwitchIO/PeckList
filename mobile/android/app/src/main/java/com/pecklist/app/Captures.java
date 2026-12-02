package com.pecklist.app;

import android.content.Context;
import android.os.Environment;
import java.io.File;

/**
 * Photos taken with the camera button (web: AttachButtons). The WebView's file chooser hands
 * capture to the phone's camera app, which writes the full photo, its location included when the
 * camera app tags one, to {@code JPEG_*.jpg} in the app's own Pictures folder, and Capacitor never
 * removes it. The web app re-encodes the photo it attaches (no location), so the original is only
 * needed for the moment it takes to read. It goes as soon as it is not (Security, M1):
 * <ul>
 *   <li>when the web app has re-encoded it ({@code discardCaptures}, shell api 19);</li>
 *   <li>when the app leaves the screen ({@link MainActivity#onStop}), except an empty file: that is
 *       a capture the camera app, now on screen, has yet to write;</li>
 *   <li>and any left over, empty ones from a cancelled capture too, once ten minutes old, on every
 *       resume.</li>
 * </ul>
 */
final class Captures {
    /** Older than this, even an empty capture file is one the camera app has given up on. */
    static final long KEEP_MS = 10 * 60 * 1000L;

    private Captures() {}

    private static File folder(Context context) {
        return context.getExternalFilesDir(Environment.DIRECTORY_PICTURES);
    }

    /** On resume: the leftovers older than {@link #KEEP_MS}; quiet on any failure. */
    static void sweep(Context context) {
        File folder = folder(context);
        if (folder != null) sweep(folder, System.currentTimeMillis());
    }

    /**
     * The photos written so far, deleted: every one once the web app has read it ({@code keepEmpty}
     * false), or, when the app leaves the screen, all but empty ones still being written.
     */
    static void discard(Context context, boolean keepEmpty) {
        File folder = folder(context);
        if (folder != null) discard(folder, keepEmpty);
    }

    /** The leftovers in {@code folder} at {@code now}, deleted; how many went. */
    static int sweep(File folder, long now) {
        int gone = 0;
        for (File file : captures(folder)) {
            if (now - file.lastModified() < KEEP_MS) continue;
            if (file.delete()) gone++;
        }
        return gone;
    }

    /** The photos in {@code folder} deleted, empty ones too unless {@code keepEmpty}; how many went. */
    static int discard(File folder, boolean keepEmpty) {
        int gone = 0;
        for (File file : captures(folder)) {
            if (keepEmpty && file.length() == 0) continue;
            if (file.delete()) gone++;
        }
        return gone;
    }

    private static File[] captures(File folder) {
        File[] files = folder.listFiles((file) -> {
            String name = file.getName();
            return file.isFile() && name.startsWith("JPEG_") && name.endsWith(".jpg");
        });
        return files == null ? new File[0] : files;
    }
}
