package com.pecklist.app;

import android.app.Activity;
import android.content.Context;
import android.os.SystemClock;
import android.text.TextUtils;
import android.webkit.ClientCertRequest;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.Logger;
import org.json.JSONObject;

/**
 * Capacitor's WebView client, plus a page of our own when the server cannot be reached on a
 * start with nothing cached yet (once the app has loaded, its service worker serves it offline,
 * after a try or two more: {@link StartRetry}).
 * Capacitor's own error page would load at https://localhost, where the bridge is not injected in
 * server mode; this one is shown at the server's origin, so its "Use another server" button can
 * reach the PeckListShell plugin.
 */
class ShellWebViewClient extends BridgeWebViewClient {

    private final Context context;
    private final Activity activity;
    private final Bridge shellBridge;
    private final StartRetry retry = new StartRetry();
    /**
     * A failed load is being tried again. Until the server's page shows, an end reported meanwhile
     * is the failed load's (its error page, or a late onPageFinished after the retry has started:
     * the launch screen went 0.6-1.2 s early on the emulator, leaving an empty screen).
     */
    private volatile boolean retrying;

    ShellWebViewClient(Bridge bridge) {
        super(bridge);
        this.context = bridge.getContext();
        this.activity = bridge.getActivity();
        this.shellBridge = bridge;
    }

    /**
     * The Play build loads nothing from a payment page (PaymentLinks), not even inside a frame,
     * which {@link #shouldOverrideUrlLoading} does not reliably see: a donation widget an older or
     * newer web app embeds stays empty.
     */
    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        android.net.Uri url = request.getUrl();
        if (PaymentLinks.blocked(Distribution.isPlay(), url.getScheme(), url.getHost(), url.getPath())) {
            return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null,
                new java.io.ByteArrayInputStream(new byte[0]));
        }
        if (WholeStoreRead.asks(request.getMethod(), url.getPath(), request.getRequestHeaders())) {
            String origin = url.getScheme() + "://" + url.getEncodedAuthority();
            if (WholeStoreRead.fromElsewhere(request.getRequestHeaders(), origin)) return WholeStoreRead.answer(null, false);
            return wholeStore(origin);
        }
        return super.shouldInterceptRequest(view, request);
    }

    /** The page's whole native store (api 18, {@link WholeStoreRead}), for a page on {@code origin}. */
    private WebResourceResponse wholeStore(String origin) {
        try {
            com.getcapacitor.PluginHandle handle = shellBridge.getPlugin("PeckListShell");
            if (handle == null) return WholeStoreRead.answer(null, false);
            return WholeStoreRead.answer(((ShellPlugin) handle.getInstance()).wholeStore(origin), false);
        } catch (Exception failed) {
            Logger.error("The whole native store could not be read", failed);
            return WholeStoreRead.answer(null, true);
        }
    }

    /** The page's first paint is ready: the launch screen can go (MainActivity.holdLaunchScreen). */
    @Override
    public void onPageCommitVisible(WebView view, String url) {
        super.onPageCommitVisible(view, url);
        shown(view);
    }

    /**
     * The page has loaded, its start-up screen long since in it. Also lets the launch screen go,
     * in case a WebView only reports the first paint once it draws, which the launch screen holds
     * back.
     */
    @Override
    public void onPageFinished(WebView view, String url) {
        super.onPageFinished(view, url);
        shown(view);
    }

    /** The launch screen can go, unless a retry is on its way and this is not yet the web app's page. */
    private void shown(WebView view) {
        if (!(activity instanceof MainActivity)) return;
        if (!retrying) {
            ((MainActivity) activity).pageShown();
            return;
        }
        // The web app's page has its root (with the start-up screen in it) from its first paint.
        view.evaluateJavascript("document.getElementById('root')!==null", painted -> {
            if (!retrying || !"true".equals(painted)) return;
            retrying = false;
            ((MainActivity) activity).pageShown();
        });
    }

    /** The server (or its proxy) wants a client certificate: mutual TLS (R-FB-158). */
    @Override
    public void onReceivedClientCertRequest(WebView view, ClientCertRequest request) {
        if (activity == null) {
            request.cancel();
            return;
        }
        ClientCert.answer(activity, request);
    }

    /**
     * The server's page failed to load. For a reason that may pass (no network, a name not found,
     * refused, timed out: {@link StartRetry#outage}), once or twice more first, as the service
     * worker may have the page cached and only have been starting; then the offline page.
     */
    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        super.onReceivedError(view, request, error);
        if (!request.isForMainFrame()) return;
        if (StartRetry.outage(error.getErrorCode())) failed(view, request);
        else showOffline(view, request);
    }

    @Override
    public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
        super.onReceivedHttpError(view, request, response);
        // A proxy that cannot reach the server answers for it; any other status is the server's own.
        // The worker may have the page cached here too: the proxy's answer can come first.
        if (request.isForMainFrame() && StartRetry.proxyOutage(response.getStatusCode())) failed(view, request);
    }

    /** A main-frame load failed for a reason that may pass: load it again, or the offline page. */
    private void failed(WebView view, WebResourceRequest request) {
        String url = request.getUrl().toString();
        String server = ServerChoice.get(context);
        boolean ours = server != null && ServerChoice.sameOrigin(server, url);
        long wait = retry.next(SystemClock.uptimeMillis(), ours, request.getMethod());
        if (wait >= 0) {
            // The launch screen stays up meanwhile (onPageFinished comes for the failed load too).
            retrying = true;
            view.postDelayed(() -> view.loadUrl(url), wait);
            return;
        }
        showOffline(view, request);
    }

    /**
     * The server sent the WebView to another site first: a sign-in page in front of it (Gate). A
     * provider's own pages, while one runs in the WebView, are let through (ShellPlugin).
     */
    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        String server = ServerChoice.get(context);
        String url = request.getUrl().toString();
        String scheme = request.getUrl().getScheme();
        // The Play build opens no page to pay or donate on (PaymentLinks): handled, by doing nothing,
        // so a link in an older server's web app stays where it is.
        if (PaymentLinks.blocked(Distribution.isPlay(), scheme, request.getUrl().getHost(), request.getUrl().getPath())) {
            Logger.info("PeckList", "Not opening a payment link in the Google Play build");
            return true;
        }
        if (server != null && request.isForMainFrame() && request.isRedirect() && !ShellPlugin.lettingThrough()
            && ("https".equals(scheme) || "http".equals(scheme)) && Gate.elsewhere(server, url)) {
            showGate(view);
            return true;
        }
        return super.shouldOverrideUrlLoading(view, request);
    }

    private void showOffline(WebView view, WebResourceRequest request) {
        String server = ServerChoice.get(context);
        if (server == null || !ServerChoice.sameOrigin(server, request.getUrl().toString())) return;
        showOffline(view);
    }

    /** The page that says the server is out of reach, and why when Android is the reason. */
    void showOffline(WebView view) {
        String server = ServerChoice.get(context);
        if (server == null) return;
        retrying = false;
        String host = server.replaceFirst("^https?://", "");
        // Quoted as JavaScript, then as an attribute (audit A5): safe whatever the address holds,
        // not only because ServerChoice.normalize keeps it an origin.
        String tryAgain = TextUtils.htmlEncode("location.replace(" + JSONObject.quote(server + "/") + ")");
        String retryButton = "<button class=\"go\" onclick=\"" + tryAgain + "\">" + E(R.string.offline_retry) + "</button>";
        String otherButton = shellButton("other", R.string.offline_other, "chooseServer", "{}");
        // Out of reach because Android 17 keeps the app off the local network (LocalNetwork): say
        // that, with the way to allow it, rather than "check your connection". The lookup is why
        // this is decided off the main thread.
        new Thread(() -> {
            boolean notAllowed = LocalNetwork.blocked(context, server);
            String allow = TextUtils.htmlEncode(
                "Capacitor.nativePromise('PeckListShell','allowLocalNetwork',{}).then(function(a){if(a&&a.granted)location.replace("
                    + JSONObject.quote(server + "/") + ")})");
            String page = notAllowed
                ? card(
                    context.getString(R.string.local_network_title),
                    context.getString(R.string.local_network_body, host),
                    "<button class=\"go shell\" hidden onclick=\"" + allow + "\">" + E(R.string.local_network_allow) + "</button>" +
                    "<button class=\"other\" onclick=\"" + tryAgain + "\">" + E(R.string.offline_retry) + "</button>" + otherButton)
                : card(context.getString(R.string.offline_title), context.getString(R.string.offline_body, host), retryButton + otherButton);
            view.post(() -> view.loadDataWithBaseURL(server + "/", page, "text/html", "utf-8", null));
        }, "pecklist-offline").start();
    }

    /** Sign in to the gate in a browser tab (passkeys work there), or here when it has none. */
    void showGate(WebView view) {
        String server = ServerChoice.get(context);
        if (server == null) return;
        retrying = false;
        String host = server.replaceFirst("^https?://", "");
        view.post(() -> view.loadDataWithBaseURL(server + "/", card(
            context.getString(R.string.gate_title),
            context.getString(R.string.gate_body, host),
            shellButton("go", R.string.gate_sign_in, "passGate", "{}") +
            shellButton("other", R.string.gate_here, "passGate", "{inApp:true}") +
            // A gate that keeps its cookie to itself (Pangolin): a share link for this server,
            // loaded here once, gives this WebView the gate's session the way a browser gets it.
            "<label class=\"shell\" hidden>" + E(R.string.gate_link_hint) +
            "<input id=\"link\" type=\"url\" inputmode=\"url\" autocomplete=\"off\" placeholder=\"https://\"></label>" +
            "<button class=\"other shell\" hidden onclick=\"Capacitor.nativePromise('PeckListShell','passGate',{link:document.getElementById('link').value})\">" +
            E(R.string.gate_link_use) + "</button>" +
            shellButton("other", R.string.offline_other, "chooseServer", "{}")
        ), "text/html", "utf-8", null));
    }

    /** A button that asks the shell (hidden until the bridge is there). */
    private String shellButton(String kind, int label, String method, String options) {
        return "<button class=\"" + kind + " shell\" hidden onclick=\"Capacitor.nativePromise('PeckListShell','" + method + "'," + options + ")\">" +
            E(label) + "</button>";
    }

    private String E(int text) {
        return TextUtils.htmlEncode(context.getString(text));
    }

    private static String card(String title, String body, String buttons) {
        return (
            "<!doctype html><html><head><meta charset=\"utf-8\">" +
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
            "<style>" +
            ":root{color-scheme:light dark;--bg:#FAFAF7;--card:#fff;--text:#1F2421;--muted:#5E6662;--line:#DADDD8;--accent:#548149;--on:#fff}" +
            "@media (prefers-color-scheme:dark){:root{--bg:#1B1D1F;--card:#232628;--text:#E6E9E6;--muted:#A3ABA7;--line:#33383A;--accent:#94B38C;--on:#0F1A0D}}" +
            "body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);" +
            "font:16px/1.5 system-ui,Roboto,sans-serif;padding:16px;box-sizing:border-box}" +
            "main{width:100%;max-width:380px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:28px 24px;box-sizing:border-box}" +
            "h1{font-size:1.375rem;margin:0 0 4px}p{color:var(--muted);margin:0 0 24px;font-size:.875rem}" +
            "button{width:100%;border:0;border-radius:8px;padding:12px 16px;font:inherit;font-weight:600;cursor:pointer}" +
            ".go{background:var(--accent);color:var(--on)}.other{background:none;color:var(--accent);margin-top:8px}" +
            "label{display:block;margin-top:20px;font-size:.875rem;color:var(--muted)}" +
            "input{display:block;width:100%;margin-top:6px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;" +
            "font:inherit;box-sizing:border-box;background:var(--bg);color:var(--text)}" +
            "</style></head><body><main>" +
            "<h1>" + TextUtils.htmlEncode(title) + "</h1>" +
            "<p>" + TextUtils.htmlEncode(body) + "</p>" +
            buttons +
            "</main><script>" +
            "if(window.Capacitor&&Capacitor.nativePromise){document.querySelectorAll('.shell').forEach(function(b){b.hidden=false})}" +
            "</script></body></html>"
        );
    }
}
