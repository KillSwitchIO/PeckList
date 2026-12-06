package com.pecklist.app;

/**
 * Where the launch screen's icon goes as it hands over to the page: to the page's own mark,
 * measured on the page as it first shows (MainActivity.pageShown). A current page puts its mark in
 * the middle of the screen, where the launch screen draws the icon (LaunchPlace), so nothing moves;
 * an older web build puts it in the middle of the WebView, between the system bars, and the icon
 * moves there as it fades. Measured from where both are on the screen, since where the system
 * draws the launch screen differs.
 */
final class LaunchHandOver {
    private LaunchHandOver() {}

    /** Asks the page where its start-up mark's middle is (CSS px from the WebView's top), or null. */
    static final String MARK_MIDDLE =
        "(function(){var m=document.querySelector('.pl-boot-mark');if(!m)return null;"
            + "var r=m.getBoundingClientRect();return r.height>0?r.top+r.height/2:null;})()";

    /** The page's answer to {@link #MARK_MIDDLE}: the mark's middle in CSS px, or null without one. */
    static Float markMiddle(String answer) {
        if (answer == null) return null;
        try {
            float middle = Float.parseFloat(answer.trim());
            return Float.isNaN(middle) || Float.isInfinite(middle) ? null : middle;
        } catch (NumberFormatException notANumber) {
            return null; // "null": no mark on the page
        }
    }

    /**
     * How far down the icon moves (up when negative) so its middle meets the page's mark; without a
     * mark measured, the middle of the WebView.
     */
    static float iconMove(int iconTop, int iconHeight, int pageTop, int pageHeight, Float markMiddle, float density) {
        if (iconHeight <= 0 || pageHeight <= 0) return 0f;
        float target = markMiddle != null ? pageTop + markMiddle * density : pageTop + pageHeight / 2f;
        return target - (iconTop + iconHeight / 2f);
    }

    /** As above, to the middle of the WebView. */
    static float iconMove(int iconTop, int iconHeight, int pageTop, int pageHeight) {
        return iconMove(iconTop, iconHeight, pageTop, pageHeight, null, 1f);
    }
}
