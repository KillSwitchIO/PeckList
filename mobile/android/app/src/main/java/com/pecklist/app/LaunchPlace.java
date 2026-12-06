package com.pecklist.app;

import android.app.Activity;
import android.net.Uri;
import android.os.Build;
import android.view.WindowInsets;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Logger;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Where the page puts its start-up mark (web/src/app/layout/bootScreen.ts): in the middle of the
 * screen, where Android draws the launch screen's, not in the middle of the WebView. The WebView
 * sits between the system bars (MainActivity.keepClearOfSystemBars), whose heights differ (a tall
 * status bar, a thin gesture bar), so its middle is lower: the mark jumped 34 px down as the
 * launch screen handed over, in light and in dark (Ben, 0.18.0-rc.4). The page gets the difference
 * before any of its own scripts run, as {@code window.pecklistLaunchNudge} in CSS px (negative:
 * up); public/boot.js applies it before the first paint.
 */
final class LaunchPlace {
    private LaunchPlace() {}

    /** How far the page's mark moves (CSS px, up when negative) so its middle is the screen's. */
    static float nudge(int barsTop, int barsBottom, float density) {
        if (density <= 0) return 0f;
        return (barsBottom - barsTop) / 2f / density;
    }

    /** What the page runs first: the nudge, rounded to a tenth of a CSS px. */
    static String script(float nudge) {
        return String.format(Locale.ROOT, "window.pecklistLaunchNudge=%.1f;", nudge);
    }

    /**
     * Before the page loads (ShellPlugin.load, ahead of Capacitor's first load): the nudge for this
     * window's bars, for the app's own pages, bundled or on the chosen server. Android 11 and later
     * say the bars before the window is laid out; before that, or on a WebView without the feature,
     * the page keeps its mark in the middle of the WebView and the launch screen's moves there as
     * it fades (MainActivity.handOver).
     */
    static void tellPage(Activity activity, WebView webView, String localUrl, String server) {
        if (activity == null || webView == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return;
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        WindowInsets insets = activity.getWindowManager().getCurrentWindowMetrics().getWindowInsets();
        android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
        float density = activity.getResources().getDisplayMetrics().density;
        Set<String> origins = new LinkedHashSet<>();
        for (String url : new String[] {localUrl, server}) {
            String origin = originOf(url);
            if (origin != null) origins.add(origin);
        }
        if (origins.isEmpty()) return;
        try {
            WebViewCompat.addDocumentStartJavaScript(webView, script(nudge(bars.top, bars.bottom, density)), origins);
        } catch (IllegalArgumentException error) {
            Logger.warn("PeckList", "Launch place: " + error.getMessage());
        }
    }

    private static String originOf(String url) {
        if (url == null) return null;
        Uri uri = Uri.parse(url);
        if (uri.getScheme() == null || uri.getAuthority() == null) return null;
        return uri.getScheme() + "://" + uri.getAuthority();
    }
}
