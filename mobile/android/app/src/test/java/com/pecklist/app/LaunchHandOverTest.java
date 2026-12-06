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

    /**
     * Ben (0.18.0-rc.4): the page puts its mark in the middle of the screen (LaunchPlace), where the
     * launch screen draws the icon, so the icon stays put instead of moving 35 px.
     */
    @Test
    public void iconMeetsThePagesMarkWhereverItIs() {
        float density = 2.625f;
        float markAtScreenMiddle = (1200 - PAGE_TOP) / density;
        assertEquals(0f, LaunchHandOver.iconMove(1200 - ICON / 2, ICON, PAGE_TOP, PAGE_HEIGHT, markAtScreenMiddle, density), 0.01f);
        // An older web build's mark, in the middle of the WebView: the icon moves there as before.
        float markAtPageMiddle = PAGE_HEIGHT / 2f / density;
        assertEquals(35f, LaunchHandOver.iconMove(1200 - ICON / 2, ICON, PAGE_TOP, PAGE_HEIGHT, markAtPageMiddle, density), 0.01f);
    }

    /** The page says where its mark is, or null without one (a saved screen over it, say). */
    @Test
    public void readsThePagesAnswer() {
        assertEquals(405.5f, LaunchHandOver.markMiddle("405.5"), 0f);
        assertEquals(null, LaunchHandOver.markMiddle("null"));
        assertEquals(null, LaunchHandOver.markMiddle(null));
        assertEquals(null, LaunchHandOver.markMiddle("\"x\""));
    }

    /** The page's nudge (LaunchPlace): half the bars' difference, up, in CSS px. */
    @Test
    public void thePagesNudgeIsHalfTheBarsDifference() {
        assertEquals(-13.14f, LaunchPlace.nudge(132, 63, 2.625f), 0.01f);
        assertEquals(0f, LaunchPlace.nudge(100, 100, 2f), 0f);
        assertEquals(0f, LaunchPlace.nudge(132, 63, 0f), 0f);
        assertEquals("window.pecklistLaunchNudge=-13.1;", LaunchPlace.script(-13.14f));
    }

    /** A view not laid out yet is no measure: nothing moves. */
    @Test
    public void unmeasuredViewsMoveNothing() {
        assertEquals(0f, LaunchHandOver.iconMove(0, 0, PAGE_TOP, PAGE_HEIGHT), 0f);
        assertEquals(0f, LaunchHandOver.iconMove(1056, ICON, 0, 0), 0f);
        assertEquals(0f, LaunchHandOver.iconMove(0, 0, PAGE_TOP, PAGE_HEIGHT, 400f, 2.625f), 0f);
    }
}
