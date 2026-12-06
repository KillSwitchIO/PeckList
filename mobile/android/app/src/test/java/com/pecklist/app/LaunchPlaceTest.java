package com.pecklist.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Collections;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/**
 * Which pages are told how far to move their start-up mark (LaunchPlace.tellPage): the app's own,
 * bundled or on the chosen server, and no other. The nudge's size is in LaunchHandOverTest.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class LaunchPlaceTest {

    /** The bundled page (https://localhost) and the server's, by origin: the script is matched by it. */
    @Test
    public void theBundledPageAndTheChosenServerAreTold() {
        assertEquals(
            Arrays.asList("https://localhost", "https://tasks.example.com:8443"),
            Arrays.asList(LaunchPlace.originsOf("https://localhost", "https://tasks.example.com:8443/app?x=1").toArray()));
    }

    /** Standalone, with no server chosen, only the bundled page. */
    @Test
    public void withNoServerOnlyTheBundledPage() {
        assertEquals(Collections.singletonList("https://localhost"), Arrays.asList(LaunchPlace.originsOf("https://localhost", null).toArray()));
        assertEquals(Collections.singletonList("https://localhost"), Arrays.asList(LaunchPlace.originsOf("https://localhost", "").toArray()));
    }

    /** The server chosen is the bundled address itself, or a path on it: told once. */
    @Test
    public void anOriginIsToldOnce() {
        assertEquals(1, LaunchPlace.originsOf("https://localhost", "https://localhost/app").size());
    }

    /** An address with no scheme or host names no origin, so the script is never given a wider match. */
    @Test
    public void somethingThatIsNoOriginIsLeftOut() {
        assertTrue(LaunchPlace.originsOf((String) null, "tasks.example.com", "/just/a/path").isEmpty());
    }
}
