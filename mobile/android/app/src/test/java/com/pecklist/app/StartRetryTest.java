package com.pecklist.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.webkit.WebViewClient;
import org.junit.Test;

public class StartRetryTest {

    /** A page load of the server's own failing at {@code now}. */
    private static long load(StartRetry retry, long now) {
        return retry.next(now, true, "GET");
    }

    /** A cold start offline: two more loads, then the offline page. */
    @Test
    public void loadsTwiceMoreThenGivesUp() {
        StartRetry retry = new StartRetry();
        assertEquals(150, load(retry, 5_000));
        assertEquals(600, load(retry, 5_160));
        assertEquals(-1, load(retry, 5_770));
    }

    /** Try again soon after the offline page: the worker is up, so no more tries are needed. */
    @Test
    public void aFailureSoonAfterGivingUpShowsTheOfflinePage() {
        StartRetry retry = new StartRetry();
        load(retry, 5_000);
        load(retry, 5_160);
        load(retry, 5_770);
        assertEquals(-1, load(retry, 9_000));
    }

    /** Try again minutes later, once the worker has idled again: the tries start afresh. */
    @Test
    public void aFailureLongAfterTheLastStartsAfresh() {
        StartRetry retry = new StartRetry();
        load(retry, 5_000);
        load(retry, 5_160);
        load(retry, 5_770);
        assertEquals(150, load(retry, 5_770 + StartRetry.FRESH_AFTER_MS + 1));
    }

    /** The first failure retries whatever the clock reads (uptime starts near zero). */
    @Test
    public void theFirstFailureRetriesAtAnyTime() {
        assertEquals(150, load(new StartRetry(), 0));
    }

    /** Another site's page, or a form's post (the app sign-in's redeem), is never loaded again. */
    @Test
    public void onlyTheServersOwnPageLoadsAreRetried() {
        StartRetry retry = new StartRetry();
        assertEquals(-1, retry.next(5_000, false, "GET"));
        assertEquals(-1, retry.next(5_000, true, "POST"));
        // Neither used up a try.
        assertEquals(150, load(retry, 5_010));
    }

    /**
     * Manager, 2026-12-04: a phone in airplane mode fails with "disconnected", a server it cannot
     * find with "name not resolved", neither a refused connection. Every kind of network trouble is
     * retried.
     */
    @Test
    public void everyKindOfNetworkTroubleIsRetried() {
        int[] trouble = {
            WebViewClient.ERROR_UNKNOWN,
            WebViewClient.ERROR_HOST_LOOKUP,
            WebViewClient.ERROR_CONNECT,
            WebViewClient.ERROR_TIMEOUT,
            WebViewClient.ERROR_IO,
            WebViewClient.ERROR_PROXY_AUTHENTICATION,
            WebViewClient.ERROR_TOO_MANY_REQUESTS,
            WebViewClient.ERROR_FAILED_SSL_HANDSHAKE,
        };
        for (int code : trouble) assertTrue("code " + code, StartRetry.outage(code));
    }

    /** An address the WebView cannot load at all, or one Safe Browsing stops, goes straight to the offline page. */
    @Test
    public void addressesNoSecondLoadMendsAreNotRetried() {
        assertFalse(StartRetry.outage(WebViewClient.ERROR_BAD_URL));
        assertFalse(StartRetry.outage(WebViewClient.ERROR_UNSUPPORTED_SCHEME));
        assertFalse(StartRetry.outage(WebViewClient.ERROR_UNSAFE_RESOURCE));
    }

    /** A proxy answering for a server it cannot reach is retried too; the server's own errors are not. */
    @Test
    public void aProxysGatewayErrorsAreRetried() {
        assertTrue(StartRetry.proxyOutage(502));
        assertTrue(StartRetry.proxyOutage(503));
        assertTrue(StartRetry.proxyOutage(504));
        assertFalse(StartRetry.proxyOutage(500));
        assertFalse(StartRetry.proxyOutage(404));
    }
}
