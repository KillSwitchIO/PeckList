package com.pecklist.app;

import android.webkit.WebViewClient;

/**
 * When the server's page fails to load: whether to load it again first, and after how long. With
 * the network off, a load the service worker could answer from its cache can still fail. When the
 * worker is not running (on a cold start, or once it has idled for a while), the WebView sends the
 * page's request to the network while it starts the worker, and a network that fails at once
 * fails the page before the worker is up. The failed load has started the worker, so the next one
 * is answered from the cache (found on an emulator, 2026-12-04). Two more loads, a moment apart,
 * then the offline page. A load that fails long after the last one (the offline page's Try again,
 * minutes later, when the worker has idled again) gets its tries afresh.
 */
final class StartRetry {

    /** The waits before each further load. */
    static final long[] WAITS_MS = {150, 600};
    /** A failure this long after the last one starts afresh. */
    static final long FRESH_AFTER_MS = 10_000;

    private int tries;
    private long lastAt;
    private boolean failedBefore;

    /**
     * Whether a load that failed with this {@link WebViewClient} error code may work from the cache:
     * any network trouble (no network or name found, refused, unreachable, timed out, a broken
     * connection, and the codes Android lumps under unknown). Not an address the WebView cannot load
     * at all, or one Safe Browsing stops, which no second load mends.
     */
    static boolean outage(int errorCode) {
        switch (errorCode) {
            case WebViewClient.ERROR_BAD_URL:
            case WebViewClient.ERROR_UNSUPPORTED_SCHEME:
            case WebViewClient.ERROR_UNSAFE_RESOURCE:
            case WebViewClient.ERROR_FILE:
            case WebViewClient.ERROR_FILE_NOT_FOUND:
                return false;
            default:
                return true;
        }
    }

    /** A status a proxy gives for a server it cannot reach (Bad Gateway, Unavailable, Gateway Timeout). */
    static boolean proxyOutage(int status) {
        return status == 502 || status == 503 || status == 504;
    }

    /**
     * A load failed at {@code now} (uptime ms): how long to wait before loading it again, or -1 for
     * the offline page. Only a page load of the server's own ({@code ours}, a GET): another site's
     * page is not ours to retry, and a form's post (the app sign-in's redeem) is not sent again as a
     * load. Those use up no tries.
     */
    long next(long now, boolean ours, String method) {
        if (!ours || !"GET".equalsIgnoreCase(method)) return -1;
        if (!failedBefore || now - lastAt > FRESH_AFTER_MS) tries = 0;
        failedBefore = true;
        lastAt = now;
        return tries < WAITS_MS.length ? WAITS_MS[tries++] : -1;
    }
}
