package com.pecklist.app;

import android.app.Activity;
import android.content.res.Configuration;
import android.view.View;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

/**
 * What the app draws around the page: the status and navigation bars' room, colour and icons
 * (MainActivity uses these; they are here so tests can reach them without starting the web view).
 */
final class SystemBars {
    private SystemBars() {}

    /**
     * Android 15 draws apps under the status and navigation bars. Capacitor would leave that to the
     * page's CSS on newer WebViews, which a server's older web build does not do; so the WebView is
     * kept clear of the bars here, whatever build it runs, with the app's background behind them
     * (also the theme's window background, AppTheme.NoActionBar). The content is padded, not the
     * whole window: the launch screen goes into the window as it hands over, and stays full size.
     */
    static void keepClear(Activity activity) {
        View root = activity.getWindow().getDecorView();
        View content = activity.findViewById(android.R.id.content);
        root.setBackgroundColor(ContextCompat.getColor(activity, R.color.system_bars));
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            int kinds = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();
            Insets bars = insets.getInsets(kinds);
            Insets keyboard = insets.getInsets(WindowInsetsCompat.Type.ime());
            content.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, keyboard.bottom));
            // Used up here, so the page's env(safe-area-inset-*) is 0 and nothing pads twice.
            return new WindowInsetsCompat.Builder(insets)
                .setInsets(kinds, Insets.NONE)
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                .build();
        });
        root.requestApplyInsets();
    }

    /** Whether a configuration is the dark one. */
    static boolean isNight(Configuration config) {
        return (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /**
     * Light or dark changed while the app is open: picked in the app (NightMode) or, on the phone's
     * own, on the phone. The bars' icons and the backgrounds behind the bars and the page follow it.
     * Capacitor's SystemBars styles the icons too, but with the light or dark it worked out at the
     * start, so a dark app kept dark icons on its dark bars.
     *
     * @param webView the page's view, or null before there is one
     */
    static void followNightMode(Activity activity, Configuration config, WebView webView) {
        boolean night = isNight(config);
        View root = activity.getWindow().getDecorView();
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(activity.getWindow(), root);
        bars.setAppearanceLightStatusBars(!night);
        bars.setAppearanceLightNavigationBars(!night);
        root.setBackgroundColor(ContextCompat.getColor(activity, R.color.system_bars));
        if (webView != null) webView.setBackgroundColor(ContextCompat.getColor(activity, R.color.launch_background));
    }
}
