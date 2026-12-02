package com.pecklist.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class CapturesTest {

    @Rule
    public TemporaryFolder folder = new TemporaryFolder();

    private File file(String name, long modified) throws IOException {
        File file = folder.newFile(name);
        assertTrue(file.setLastModified(modified));
        return file;
    }

    /** The camera's old photos go; one just taken, and anything else in the folder, stays. */
    @Test
    public void sweepsOnlyOldCaptures() throws IOException {
        long now = 1_800_000_000_000L;
        File old = file("JPEG_20261201_143005_123.jpg", now - Captures.KEEP_MS - 1000);
        File fresh = file("JPEG_20261201_144500_456.jpg", now - 5_000);
        File other = file("cover.jpg", now - Captures.KEEP_MS * 10);
        File odd = file("JPEG_note.txt", now - Captures.KEEP_MS * 10);
        assertEquals(1, Captures.sweep(folder.getRoot(), now));
        assertFalse(old.exists());
        assertTrue(fresh.exists());
        assertTrue(other.exists());
        assertTrue(odd.exists());
    }

    /**
     * Once read, every capture goes at once; leaving the screen spares only an empty one, which the
     * camera app (then on screen) has yet to write (Security, M1).
     */
    @Test
    public void discardsCapturesAtOnce() throws IOException {
        long now = 1_800_000_000_000L;
        File read = file("JPEG_20261201_143005_123.jpg", now - 2_000);
        java.nio.file.Files.write(read.toPath(), new byte[] {1, 2, 3});
        File writing = file("JPEG_20261201_143010_456.jpg", now);
        File other = file("cover.jpg", now);
        assertEquals(1, Captures.discard(folder.getRoot(), true));
        assertFalse(read.exists());
        assertTrue(writing.exists());
        assertEquals(1, Captures.discard(folder.getRoot(), false));
        assertFalse(writing.exists());
        assertTrue(other.exists());
        assertEquals(0, Captures.discard(new File(folder.getRoot(), "absent"), false));
    }

    /** A folder that isn't there yet is nothing to do. */
    @Test
    public void missingFolderIsQuiet() {
        assertEquals(0, Captures.sweep(new File(folder.getRoot(), "absent"), 0));
    }

    /**
     * The camera app takes the photo with no permission of ours only while no manifest declares
     * CAMERA: with it, Capacitor would ask on the tap and a refusal would leave the button dead.
     */
    @Test
    public void manifestsDeclareNoCamera() throws IOException {
        File main = new File("src/main/AndroidManifest.xml");
        assertTrue(main.getAbsolutePath(), main.isFile());
        for (String set : new String[] {"main", "foss", "play"}) {
            File manifest = new File("src/" + set + "/AndroidManifest.xml");
            if (!manifest.isFile()) continue;
            String text = new String(Files.readAllBytes(manifest.toPath()), StandardCharsets.UTF_8);
            assertFalse(set, text.contains("android.permission.CAMERA"));
        }
    }
}
