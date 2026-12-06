package com.pecklist.app;

import android.app.UiModeManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import androidx.appcompat.app.AppCompatDelegate;

/**
 * Light or dark as picked in the app (Settings &gt; Appearance: light, dark or the phone's own;
 * shell api 20, web/src/app/native/nativeTheme.ts), for what Android draws before the page can say:
 * the launch screen, the window and the WebView behind the page. These used to follow the phone's
 * own setting only, so the app set to dark on a light phone started on a white screen, then turned
 * dark as the page painted (Ben, 0.18.0-rc.4), and the other way round.
 *
 * <p>From Android 12 the system keeps the app's choice (UiModeManager.setApplicationNightMode) and
 * draws the next launch screen in it. Before that, the launch screen is drawn before any of the
 * app's code runs, in the phone's own setting; the app's window takes the choice from its first
 * frame (AppCompat, put back at every start from here).
 */
final class NightMode {
    private static final String PREFS = "pecklist.theme";
    private static final String MODE = "mode";

    static final String LIGHT = "light";
    static final String DARK = "dark";
    static final String SYSTEM = "system";

    private NightMode() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** The app's mode as the web app names it; anything else (an older or newer name) is the phone's own. */
    static String modeOf(String mode) {
        return LIGHT.equals(mode) || DARK.equals(mode) ? mode : SYSTEM;
    }

    /** UiModeManager's night mode for a mode (setApplicationNightMode, Android 12 and later). */
    static int uiMode(String mode) {
        switch (modeOf(mode)) {
            case LIGHT: return UiModeManager.MODE_NIGHT_NO;
            case DARK: return UiModeManager.MODE_NIGHT_YES;
            default: return UiModeManager.MODE_NIGHT_AUTO;
        }
    }

    /** AppCompat's night mode for a mode (the app's own windows, before Android 12). */
    static int compatMode(String mode) {
        switch (modeOf(mode)) {
            case LIGHT: return AppCompatDelegate.MODE_NIGHT_NO;
            case DARK: return AppCompatDelegate.MODE_NIGHT_YES;
            default: return AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM;
        }
    }

    /** The mode the app last said; the phone's own until it has. */
    static String stored(Context context) {
        return modeOf(prefs(context).getString(MODE, SYSTEM));
    }

    /** The app's mode from now on. False when it already was. Main thread. */
    static boolean set(Context context, String mode) {
        String picked = modeOf(mode);
        if (picked.equals(stored(context))) return false;
        prefs(context).edit().putString(MODE, picked).apply();
        apply(context, picked);
        return true;
    }

    /** At every start, before any window: the mode last said (Android keeps it itself from 12 on). Main thread. */
    static void restore(Context context) {
        apply(context, stored(context));
    }

    private static void apply(Context context, String mode) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            UiModeManager manager = context.getSystemService(UiModeManager.class);
            if (manager != null) manager.setApplicationNightMode(uiMode(mode));
        } else {
            AppCompatDelegate.setDefaultNightMode(compatMode(mode));
        }
    }
}
