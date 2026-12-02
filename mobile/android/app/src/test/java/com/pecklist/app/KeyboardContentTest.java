package com.pecklist.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.content.ClipDescription;
import android.content.Context;
import android.net.Uri;
import android.view.View;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputContentInfo;
import androidx.core.view.inputmethod.EditorInfoCompat;
import androidx.core.view.inputmethod.InputConnectionCompat;
import androidx.test.core.app.ApplicationProvider;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/** The keyboard's pictures (Ben, 2026-12-02): offered, read once, never the app's own files. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class KeyboardContentTest {

    private static final int GRANT = InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION;

    private final Context app = ApplicationProvider.getApplicationContext();

    @After
    public void stopListening() {
        KeyboardContent.listen(null);
    }

    /** The web app listening, handing each picture to `take`. */
    private static void listening(java.util.function.BiConsumer<String, byte[]> take) {
        KeyboardContent.listen(new KeyboardContent.Listener() {
            @Override
            public boolean listening() {
                return true;
            }

            @Override
            public void received(String mime, byte[] bytes) {
                take.accept(mime, bytes);
            }
        });
    }

    private InputConnection wrapped(EditorInfo info) {
        View view = new View(app);
        return KeyboardContent.wrap(view, new BaseInputConnection(view, true), info);
    }

    private static InputContentInfo picture(Uri uri, String mime) {
        return new InputContentInfo(uri, new ClipDescription("", new String[] {mime}));
    }

    /** A field offers the keyboard pictures, so it no longer says the app takes none. */
    @Test
    public void offersPictures() {
        listening((mime, data) -> {});
        EditorInfo info = new EditorInfo();
        assertTrue(wrapped(info) != null);
        assertArrayEquals(new String[] {"image/*"}, EditorInfoCompat.getContentMimeTypes(info));
    }

    /**
     * A web app that doesn't listen (an older one from the server) is offered none, so the
     * keyboard says so as before, and a picture sent anyway is refused rather than piled up.
     */
    @Test
    public void offersNoneWhileTheWebAppDoesNotListen() {
        View view = new View(app);
        InputConnection own = new BaseInputConnection(view, true);
        EditorInfo none = new EditorInfo();
        assertSame(own, KeyboardContent.wrap(view, own, none));
        assertEquals(0, EditorInfoCompat.getContentMimeTypes(none).length);
        KeyboardContent.listen(new KeyboardContent.Listener() {
            @Override
            public boolean listening() {
                return false;
            }

            @Override
            public void received(String mime, byte[] bytes) {
                throw new AssertionError("nothing is read for a web app that isn't listening");
            }
        });
        EditorInfo quiet = new EditorInfo();
        assertSame(own, KeyboardContent.wrap(view, own, quiet));
        assertEquals(0, EditorInfoCompat.getContentMimeTypes(quiet).length);
        Uri uri = Uri.parse("content://com.example.keyboard.provider/sticker/3");
        assertFalse(KeyboardContent.accept(app, androidx.core.view.inputmethod.InputContentInfoCompat.wrap(picture(uri, "image/png")), GRANT));
    }

    /** A WebView that offers some itself is left as it is; no connection stays none. */
    @Test
    public void leavesTheWebViewsOwn() {
        listening((mime, data) -> {});
        View view = new View(app);
        EditorInfo info = new EditorInfo();
        EditorInfoCompat.setContentMimeTypes(info, new String[] {"image/png"});
        InputConnection own = new BaseInputConnection(view, true);
        assertSame(own, KeyboardContent.wrap(view, own, info));
        assertArrayEquals(new String[] {"image/png"}, EditorInfoCompat.getContentMimeTypes(info));
        assertNull(KeyboardContent.wrap(view, null, new EditorInfo()));
    }

    /** A picture inserted is read once and handed on with its type. */
    @Test
    public void handsOnAPicture() throws InterruptedException {
        Uri uri = Uri.parse("content://com.example.keyboard.provider/sticker/1");
        byte[] bytes = "not really a png".getBytes(StandardCharsets.UTF_8);
        shadowOf(app.getContentResolver()).registerInputStream(uri, new ByteArrayInputStream(bytes));
        CountDownLatch got = new CountDownLatch(1);
        AtomicReference<String> type = new AtomicReference<>();
        AtomicReference<byte[]> read = new AtomicReference<>();
        listening((mime, data) -> {
            type.set(mime);
            read.set(data);
            got.countDown();
        });
        assertTrue(wrapped(new EditorInfo()).commitContent(picture(uri, "image/png"), GRANT, null));
        assertTrue(got.await(5, TimeUnit.SECONDS));
        assertEquals("image/png", type.get());
        assertArrayEquals(bytes, read.get());
    }

    /**
     * Refused, and nothing read: the app's own file provider (a keyboard could otherwise have the
     * app hand over its own files), and anything that isn't a picture. (A file path never gets
     * this far: Android refuses to make an insert of one; readsOnlyOtherAppsContent covers it.)
     */
    @Test
    public void refusesWhatIsNotAPictureToRead() throws InterruptedException {
        CountDownLatch got = new CountDownLatch(1);
        listening((mime, data) -> got.countDown());
        InputConnection connection = wrapped(new EditorInfo());
        Uri own = Uri.parse("content://" + app.getPackageName() + ".fileprovider/pictures/JPEG_1.jpg");
        shadowOf(app.getContentResolver()).registerInputStream(own, new ByteArrayInputStream(new byte[] {1}));
        assertFalse(connection.commitContent(picture(own, "image/jpeg"), GRANT, null));
        Uri text = Uri.parse("content://com.example.keyboard.provider/clip/2");
        assertFalse(connection.commitContent(picture(text, "text/plain"), GRANT, null));
        assertFalse(got.await(200, TimeUnit.MILLISECONDS));
    }

    /** Whose address may be read: another app's content, never this app's own, never a file. */
    @Test
    public void readsOnlyOtherAppsContent() {
        String us = "com.pecklist.app";
        assertTrue(KeyboardContent.readable(Uri.parse("content://com.google.android.inputmethod.latin.fileprovider/x"), us, null));
        assertTrue(KeyboardContent.readable(Uri.parse("content://media/external/images/1"), us, "com.android.providers.media"));
        assertFalse(KeyboardContent.readable(Uri.parse("content://com.pecklist.app.fileprovider/x"), us, null));
        assertFalse(KeyboardContent.readable(Uri.parse("content://com.pecklist.app/x"), us, null));
        assertFalse(KeyboardContent.readable(Uri.parse("content://elsewhere/x"), us, us));
        assertFalse(KeyboardContent.readable(Uri.parse("file:///data/data/com.pecklist.app/x"), us, null));
        assertFalse(KeyboardContent.readable(null, us, null));
    }

    /**
     * A picture the keyboard gives no read grant for is refused: the read would otherwise use the
     * app's own access (Dev 1's review).
     */
    @Test
    public void refusesAPictureWithoutTheKeyboardsGrant() throws InterruptedException {
        Uri uri = Uri.parse("content://com.example.keyboard.provider/sticker/4");
        shadowOf(app.getContentResolver()).registerInputStream(uri, new ByteArrayInputStream(new byte[] {1}));
        CountDownLatch got = new CountDownLatch(1);
        listening((mime, data) -> got.countDown());
        assertFalse(wrapped(new EditorInfo()).commitContent(picture(uri, "image/png"), 0, null));
        assertFalse(got.await(200, TimeUnit.MILLISECONDS));
    }

    /** One over the size read is not read at all. */
    @Test
    public void readsUpToTheCap() throws IOException {
        byte[] bytes = new byte[100];
        assertEquals(100, KeyboardContent.readCapped(new ByteArrayInputStream(bytes), 100).length);
        assertNull(KeyboardContent.readCapped(new ByteArrayInputStream(new byte[101]), 100));
    }

    /** The activity's layout holds the app's WebView, under the id the bridge looks for. */
    @Test
    public void layoutHoldsTheShellWebView() throws IOException {
        File layout = new File("src/main/res/layout/capacitor_bridge_layout_main.xml");
        assertTrue(layout.getAbsolutePath(), layout.isFile());
        String text = new String(Files.readAllBytes(layout.toPath()), StandardCharsets.UTF_8);
        assertTrue(text.contains("<com.pecklist.app.ShellWebView"));
        assertTrue(text.contains("android:id=\"@+id/webview\""));
    }
}
