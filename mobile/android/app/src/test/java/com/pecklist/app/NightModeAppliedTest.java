package com.pecklist.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.app.UiModeManager;
import android.content.Context;
import androidx.appcompat.app.AppCompatDelegate;
import androidx.test.core.app.ApplicationProvider;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowUIModeManager;

/**
 * The light or dark picked in the app reaches what Android draws before the page (NightMode.set,
 * from the shell's setTheme, api 20): the system's own per-app night mode from Android 12, so the
 * next launch screen is in it, and AppCompat's for the app's windows before that. The app set to
 * dark on a light phone started on a white screen (Ben, 0.18.0-rc.4).
 */
@RunWith(RobolectricTestRunner.class)
public class NightModeAppliedTest {

    private Context context;

    @Before
    public void startFresh() {
        context = ApplicationProvider.getApplicationContext();
        context.getSharedPreferences("pecklist.theme", Context.MODE_PRIVATE).edit().clear().commit();
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM);
    }

    @After
    public void putThePhonesOwnBack() {
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM);
    }

    private ShadowUIModeManager system() {
        return shadowOf(context.getSystemService(UiModeManager.class));
    }

    /** Android 12 and later: a pick goes to the system, which keeps it and draws the next launch screen in it. */
    @Test
    @Config(sdk = 35)
    public void aPickGoesToTheSystemFromAndroid12() {
        assertTrue(NightMode.set(context, "dark"));
        assertEquals(UiModeManager.MODE_NIGHT_YES, system().getApplicationNightMode());
        assertTrue(NightMode.set(context, "light"));
        assertEquals(UiModeManager.MODE_NIGHT_NO, system().getApplicationNightMode());
        assertTrue(NightMode.set(context, "system"));
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, system().getApplicationNightMode());
        // AppCompat is left to the system there.
        assertEquals(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM, AppCompatDelegate.getDefaultNightMode());
    }

    /** Before Android 12 there is no per-app night mode: the app's own windows take it, through AppCompat. */
    @Test
    @Config(sdk = 30)
    public void aPickGoesToAppCompatBeforeAndroid12() {
        assertTrue(NightMode.set(context, "dark"));
        assertEquals(AppCompatDelegate.MODE_NIGHT_YES, AppCompatDelegate.getDefaultNightMode());
        assertTrue(NightMode.set(context, "light"));
        assertEquals(AppCompatDelegate.MODE_NIGHT_NO, AppCompatDelegate.getDefaultNightMode());
        assertTrue(NightMode.set(context, "system"));
        assertEquals(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM, AppCompatDelegate.getDefaultNightMode());
        // And the system's own is not asked.
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, system().getApplicationNightMode());
    }

    /** The web app says its mode at every start; one the shell already has is not applied again. */
    @Test
    @Config(sdk = 35)
    public void theSameModeAgainChangesNothing() {
        assertFalse("the phone's own is what it starts with", NightMode.set(context, "system"));
        assertTrue(NightMode.set(context, "dark"));
        assertFalse(NightMode.set(context, "dark"));
        // An unknown name is the phone's own, so it is a change from dark.
        assertTrue(NightMode.set(context, "sepia"));
        assertEquals("system", NightMode.stored(context));
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, system().getApplicationNightMode());
    }

    /** At every start the app's mode is put back before any window (PeckListApp.onCreate), from what was last said. */
    @Test
    @Config(sdk = 35)
    public void theLastPickIsPutBackAtStartFromAndroid12() {
        NightMode.set(context, "dark");
        ShadowUIModeManager.reset();
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, system().getApplicationNightMode());
        NightMode.restore(context);
        assertEquals(UiModeManager.MODE_NIGHT_YES, system().getApplicationNightMode());
    }

    @Test
    @Config(sdk = 30)
    public void theLastPickIsPutBackAtStartBeforeAndroid12() {
        NightMode.set(context, "dark");
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM);
        NightMode.restore(context);
        assertEquals(AppCompatDelegate.MODE_NIGHT_YES, AppCompatDelegate.getDefaultNightMode());
    }

    /** Before the web app has said anything the phone's own holds. */
    @Test
    @Config(sdk = 35)
    public void withNothingSaidItIsThePhonesOwn() {
        assertEquals("system", NightMode.stored(context));
        NightMode.restore(context);
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, system().getApplicationNightMode());
    }

    /** The app's process puts the last pick back before any window exists (PeckListApp.onCreate). */
    @Test
    @Config(sdk = 35)
    public void theAppsProcessPutsItBackAtStart() {
        NightMode.set(context, "dark");
        ShadowUIModeManager.reset();
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, system().getApplicationNightMode());
        ((PeckListApp) context).onCreate();
        assertEquals(UiModeManager.MODE_NIGHT_YES, system().getApplicationNightMode());
    }
}
