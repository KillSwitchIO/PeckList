package com.pecklist.app;

/**
 * Where the launch screen's icon goes as it hands over to the page: the page's bird is in the
 * middle of the WebView. Measured from where both are on the screen, since where the system draws
 * the launch screen differs (the whole screen, or inside the system bars once the app's window
 * takes it over on Android 16), so a fixed offset moved it twice there.
 */
final class LaunchHandOver {
    private LaunchHandOver() {}

    /** How far down the icon moves (up when negative) so its middle meets the page's. */
    static float iconMove(int iconTop, int iconHeight, int pageTop, int pageHeight) {
        if (iconHeight <= 0 || pageHeight <= 0) return 0f;
        return (pageTop + pageHeight / 2f) - (iconTop + iconHeight / 2f);
    }
}
