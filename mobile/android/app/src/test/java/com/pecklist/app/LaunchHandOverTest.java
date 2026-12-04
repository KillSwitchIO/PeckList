package com.pecklist.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class LaunchHandOverTest {

    // A 2,400 px phone with a 136 px status bar and a 66 px navigation bar: the WebView is
    // between them, its middle 35 px below the screen's.
    private static final int PAGE_TOP = 136;
    private static final int PAGE_HEIGHT = 2400 - 136 - 66;
    private static final int ICON = 288;

    /** Drawn in the middle of the whole screen, the icon moves down to the page's middle. */
    @Test
    public void iconInTheScreensMiddleMovesToThePagesMiddle() {
        assertEquals(35f, LaunchHandOver.iconMove(1200 - ICON / 2, ICON, PAGE_TOP, PAGE_HEIGHT), 0.01f);
    }

    /** QA (Android 16): already moved inside the bars by the system, the icon stays put. */
    @Test
    public void iconAlreadyInThePagesMiddleStays() {
        int pageMiddle = PAGE_TOP + PAGE_HEIGHT / 2;
        assertEquals(0f, LaunchHandOver.iconMove(pageMiddle - ICON / 2, ICON, PAGE_TOP, PAGE_HEIGHT), 0.01f);
    }

    /** A view not laid out yet is no measure: nothing moves. */
    @Test
    public void unmeasuredViewsMoveNothing() {
        assertEquals(0f, LaunchHandOver.iconMove(0, 0, PAGE_TOP, PAGE_HEIGHT), 0f);
        assertEquals(0f, LaunchHandOver.iconMove(1056, ICON, 0, 0), 0f);
    }
}
