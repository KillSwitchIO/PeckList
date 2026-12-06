package com.pecklist.app;

import static org.junit.Assert.assertEquals;

import android.app.UiModeManager;
import androidx.appcompat.app.AppCompatDelegate;
import org.junit.Test;

/**
 * Light or dark as picked in the app, for what Android draws before the page (NightMode): the app
 * set to dark on a light phone started on a white screen (Ben, 0.18.0-rc.4).
 */
public class NightModeTest {

    /** Light and dark are the app's own; the launch screen and the window take them, not the phone's. */
    @Test
    public void aPickedModeIsTheAppsOwn() {
        assertEquals(UiModeManager.MODE_NIGHT_NO, NightMode.uiMode("light"));
        assertEquals(UiModeManager.MODE_NIGHT_YES, NightMode.uiMode("dark"));
        assertEquals(AppCompatDelegate.MODE_NIGHT_NO, NightMode.compatMode("light"));
        assertEquals(AppCompatDelegate.MODE_NIGHT_YES, NightMode.compatMode("dark"));
    }

    /** The phone's own ("system") follows the phone, as the launch screen always did. */
    @Test
    public void systemFollowsThePhone() {
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, NightMode.uiMode("system"));
        assertEquals(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM, NightMode.compatMode("system"));
    }

    /** A mode this shell doesn't know (a newer web build's), or none, is the phone's own. */
    @Test
    public void anythingElseIsThePhonesOwn() {
        assertEquals("system", NightMode.modeOf(null));
        assertEquals("system", NightMode.modeOf("sepia"));
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, NightMode.uiMode(null));
        assertEquals(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM, NightMode.compatMode("sepia"));
    }
}
