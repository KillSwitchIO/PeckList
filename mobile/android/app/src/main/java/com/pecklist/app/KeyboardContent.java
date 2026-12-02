package com.pecklist.app;

import android.content.Context;
import android.content.pm.ProviderInfo;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import androidx.core.view.inputmethod.EditorInfoCompat;
import androidx.core.view.inputmethod.InputConnectionCompat;
import androidx.core.view.inputmethod.InputContentInfoCompat;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Pictures the keyboard inserts into the app's fields: its clipboard, a sticker, a GIF (Ben,
 * 2026-12-02: "when in notes I get pecklist does not support image pasting here"). The WebView
 * offers the keyboard no picture types, so the keyboard refused. {@link ShellWebView} offers them
 * through {@link #wrap}; a picture inserted is read once, here, and handed to the web app (the
 * "keyboardFile" event), which pastes it in the field so it attaches like any pasted picture.
 *
 * <p>No permission: the keyboard grants read access to the one picture, which is let go of once
 * read. Nothing of this app's own is read this way (its file provider), and nothing larger than
 * {@link #MAX_BYTES}. Text goes in as always.
 */
final class KeyboardContent {
    private static final String TAG = "PeckList";

    /** What the fields offer the keyboard besides text. */
    static final String[] MIME_TYPES = {"image/*"};

    /**
     * The most read from one picture: the app's default file limit (25 MB). Keyboard pictures are
     * small, and the server's own limit applies after.
     */
    static final int MAX_BYTES = 25 * 1024 * 1024;

    /** Where a picture read goes: the web app, through ShellPlugin. */
    interface Listener {
        /**
         * Whether the web app listens now. One that doesn't (an older web app from the server) is
         * offered no pictures, so the keyboard says so, as before, and nothing piles up unread.
         */
        boolean listening();

        void received(String mime, byte[] bytes);
    }

    private static volatile Listener listener;

    /** One picture read at a time, in order: a burst of inserts waits rather than all reading at once. */
    private static final ExecutorService READER = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "keyboard-picture");
        thread.setDaemon(true);
        return thread;
    });

    private KeyboardContent() {}

    static void listen(Listener next) {
        listener = next;
    }

    /**
     * The WebView's connection for a focused field, offering the keyboard pictures too while the
     * web app listens for them. Left as it is when the WebView already offers some (a later
     * WebView that takes them itself).
     */
    @SuppressWarnings("deprecation") // the listener form: it hands over the permission to release once read
    static InputConnection wrap(View view, InputConnection connection, EditorInfo info) {
        if (connection == null) return null;
        if (EditorInfoCompat.getContentMimeTypes(info).length > 0) return connection;
        Listener to = listener;
        if (to == null || !to.listening()) return connection;
        EditorInfoCompat.setContentMimeTypes(info, MIME_TYPES);
        Context app = view.getContext().getApplicationContext();
        return InputConnectionCompat.createWrapper(connection, info, (content, flags, options) -> accept(app, content, flags));
    }

    /** Takes the keyboard's picture: false (the keyboard says so) for one that isn't a readable picture. */
    static boolean accept(Context app, InputContentInfoCompat content, int flags) {
        Uri uri = content.getContentUri();
        String mime = content.getDescription().getMimeTypeCount() > 0 ? content.getDescription().getMimeType(0) : "";
        Listener to = listener;
        if (to == null || !to.listening() || mime == null || !mime.startsWith("image/")) return false;
        if (!readable(uri, app.getPackageName(), providerPackage(app, uri))) return false;
        boolean granted = (flags & InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0;
        // Only what the keyboard grants: without its grant the read would use the app's own access,
        // which may reach something shared with the app earlier (Dev 1). Android 7.0's keyboards
        // (the compat path) pass no grant flag.
        if (!granted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1) return false;
        if (granted) {
            try {
                content.requestPermission();
            } catch (RuntimeException e) {
                Log.w(TAG, "keyboard picture: no access (" + e.getClass().getSimpleName() + ")");
                return false;
            }
        }
        // Off the keyboard's thread: the read may take a moment.
        READER.execute(() -> {
            try (InputStream in = app.getContentResolver().openInputStream(uri)) {
                byte[] bytes = in == null ? null : readCapped(in, MAX_BYTES);
                if (bytes == null || bytes.length == 0) {
                    Log.w(TAG, "keyboard picture left out: empty or over " + MAX_BYTES + " bytes");
                } else {
                    to.received(mime, bytes);
                }
            } catch (IOException | RuntimeException e) {
                // The exception's message may name the address: its kind only.
                Log.w(TAG, "keyboard picture could not be read (" + e.getClass().getSimpleName() + ")");
            } finally {
                if (granted) content.releasePermission();
            }
        });
        return true;
    }

    /**
     * Whether a picture the keyboard names may be read: a content address that is not this app's
     * own (a keyboard naming the app's file provider would have it hand over its own files).
     */
    static boolean readable(Uri uri, String ownPackage, String providerPackage) {
        if (uri == null || !"content".equals(uri.getScheme())) return false;
        String authority = uri.getAuthority();
        if (authority == null || authority.isEmpty()) return false;
        if (ownPackage.equals(providerPackage)) return false;
        return !authority.equals(ownPackage) && !authority.startsWith(ownPackage + ".");
    }

    /** The app whose provider serves `uri`, when the phone says; null when it doesn't. */
    private static String providerPackage(Context app, Uri uri) {
        if (uri == null || uri.getAuthority() == null) return null;
        try {
            ProviderInfo provider = app.getPackageManager().resolveContentProvider(uri.getAuthority(), 0);
            return provider == null ? null : provider.packageName;
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** All of `in`, or null when it is longer than `max` bytes. */
    static byte[] readCapped(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[64 * 1024];
        int total = 0;
        for (int read; (read = in.read(buffer)) != -1; ) {
            total += read;
            if (total > max) return null;
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }
}
