package com.pecklist.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.app.Activity;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.graphics.drawable.ColorDrawable;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.FrameLayout;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/**
 * What the app draws around the page (SystemBars), from Ben's 0.18.0-rc.4 phone: the launch mark
 * moved 34 px at the hand-over because the bars' padding was on the whole window, so the launch
 * screen handed over into the middle between the bars; in dark the bars turned AppCompat's #303030;
 * and the bars' icons kept the start's light or dark when it changed while the app was open.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class SystemBarsTest {

    private static final int LIGHT_BACKGROUND = 0xFFFAFAF7;
    private static final int DARK_BACKGROUND = 0xFF1B1D1F;

    private static Activity started() {
        Activity activity = Robolectric.buildActivity(Activity.class).create().start().resume().visible().get();
        activity.setContentView(new FrameLayout(activity));
        return activity;
    }

    private static WindowInsets insets(int top, int bottom, int keyboard) {
        return new WindowInsets.Builder()
            .setInsets(WindowInsets.Type.systemBars(), Insets.of(0, top, 0, bottom))
            .setInsets(WindowInsets.Type.ime(), Insets.of(0, 0, 0, keyboard))
            .build();
    }

    private static int backgroundOf(View view) {
        return ((ColorDrawable) view.getBackground()).getColor();
    }

    private static Configuration night(Activity activity, boolean dark) {
        Configuration config = new Configuration(activity.getResources().getConfiguration());
        config.uiMode = (config.uiMode & ~Configuration.UI_MODE_NIGHT_MASK)
            | (dark ? Configuration.UI_MODE_NIGHT_YES : Configuration.UI_MODE_NIGHT_NO);
        return config;
    }

    /**
     * The bars' room is the content's padding, not the window's: the launch screen goes into the
     * window as it hands over, so a padded window put it, and the page's mark, between the bars.
     */
    @Test
    public void theBarsRoomIsTheContentsPaddingNotTheWindows() {
        Activity activity = started();
        SystemBars.keepClear(activity);
        View window = activity.getWindow().getDecorView();
        View content = activity.findViewById(android.R.id.content);

        window.dispatchApplyWindowInsets(insets(132, 63, 0));
        assertEquals(132, content.getPaddingTop());
        assertEquals(63, content.getPaddingBottom());
        assertEquals(0, window.getPaddingTop());
        assertEquals(0, window.getPaddingBottom());
    }

    /** The keyboard takes the bottom when it is taller than the navigation bar, and the bars' room comes back when it goes. */
    @Test
    public void theKeyboardTakesTheBottomWhileItIsUp() {
        Activity activity = started();
        SystemBars.keepClear(activity);
        View window = activity.getWindow().getDecorView();
        View content = activity.findViewById(android.R.id.content);

        window.dispatchApplyWindowInsets(insets(132, 63, 800));
        assertEquals(800, content.getPaddingBottom());
        assertEquals(132, content.getPaddingTop());
        window.dispatchApplyWindowInsets(insets(132, 63, 0));
        assertEquals(63, content.getPaddingBottom());
        assertEquals(0, window.getPaddingBottom());
    }

    /** Behind the bars is the app's own background, not AppCompat's #303030. */
    @Test
    public void behindTheBarsIsTheAppsBackgroundInLight() {
        Activity activity = started();
        SystemBars.keepClear(activity);
        assertEquals(LIGHT_BACKGROUND, backgroundOf(activity.getWindow().getDecorView()));
    }

    @Test
    @Config(qualifiers = "night")
    public void behindTheBarsIsTheAppsBackgroundInDark() {
        Activity activity = started();
        SystemBars.keepClear(activity);
        assertEquals(DARK_BACKGROUND, backgroundOf(activity.getWindow().getDecorView()));
    }

    /** A change made while the app is open: icons light on dark bars and dark on light ones, and back. */
    @Test
    public void theBarsIconsFollowALightOrDarkChangeWhileTheAppRuns() {
        Activity activity = started();
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(activity.getWindow(), activity.getWindow().getDecorView());

        SystemBars.followNightMode(activity, night(activity, true), null);
        assertFalse("dark bars take light icons", bars.isAppearanceLightStatusBars());
        assertFalse(bars.isAppearanceLightNavigationBars());

        SystemBars.followNightMode(activity, night(activity, false), null);
        assertTrue("light bars take dark icons", bars.isAppearanceLightStatusBars());
        assertTrue(bars.isAppearanceLightNavigationBars());

        SystemBars.followNightMode(activity, night(activity, true), null);
        assertFalse(bars.isAppearanceLightStatusBars());
    }

    /** And the backgrounds behind the bars and the page take the new colours with them. */
    @Test
    @Config(qualifiers = "night")
    public void theBackgroundsFollowToo() {
        Activity activity = started();
        WebView page = new WebView(activity);
        SystemBars.followNightMode(activity, night(activity, true), page);
        assertEquals(DARK_BACKGROUND, backgroundOf(activity.getWindow().getDecorView()));
        assertEquals(DARK_BACKGROUND, shadowOf(page).getBackgroundColor());
    }

    @Test
    public void theBackgroundsFollowInLightToo() {
        Activity activity = started();
        WebView page = new WebView(activity);
        SystemBars.followNightMode(activity, night(activity, false), page);
        assertEquals(LIGHT_BACKGROUND, backgroundOf(activity.getWindow().getDecorView()));
        assertEquals(LIGHT_BACKGROUND, shadowOf(page).getBackgroundColor());
    }

    /** Before the page's view exists (a change during start) there is nothing to colour but the window. */
    @Test
    public void withoutAPageOnlyTheWindowFollows() {
        Activity activity = started();
        SystemBars.followNightMode(activity, night(activity, false), null);
        assertEquals(LIGHT_BACKGROUND, backgroundOf(activity.getWindow().getDecorView()));
    }

    @Test
    public void onlyTheNightUiModeIsDark() {
        Configuration config = new Configuration();
        config.uiMode = Configuration.UI_MODE_NIGHT_YES | Configuration.UI_MODE_TYPE_NORMAL;
        assertTrue(SystemBars.isNight(config));
        config.uiMode = Configuration.UI_MODE_NIGHT_NO;
        assertFalse(SystemBars.isNight(config));
        config.uiMode = Configuration.UI_MODE_NIGHT_UNDEFINED;
        assertFalse(SystemBars.isNight(config));
    }
}
