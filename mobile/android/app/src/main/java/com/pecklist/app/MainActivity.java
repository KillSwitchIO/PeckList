package com.pecklist.app;

import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AlertDialog;
import androidx.core.content.ContextCompat;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.splashscreen.SplashScreenViewProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.Logger;
import com.getcapacitor.WebViewListener;

/** The one screen: the web app in a WebView, on the chosen server or standalone (ADR-0017). */
public class MainActivity extends BridgeActivity {

    /** Asks the web app to use Back (web/src/app/native/back.ts): true, false, or null from an older build without it. */
    private static final String ASK_WEB_APP = "typeof window.pecklistBack === 'function' ? window.pecklistBack() === true : null";

    /** The launcher shortcut (res/xml/shortcuts.xml): back to the connect page, whatever the server runs. */
    static final String CHOOSE_SERVER = "com.pecklist.app.CHOOSE_SERVER";

    /** The app's own Change server, which goes without asking (Consent.toChangeServer). In-process only. */
    static Intent chooseServer(Context context) {
        return NotificationToken.stamp(context, new Intent(context, MainActivity.class).setAction(CHOOSE_SERVER));
    }

    /** A second Back within this long leaves the app. */
    private static final long BACK_AGAIN_MS = 2000;

    private static volatile boolean showing;

    /**
     * The launch screen stays until the page has painted its own start-up screen, the same bird in
     * the same place (web/src/app/layout/bootScreen.ts), whose ring then shows if the start takes
     * long. This is only a safety net for a page that never paints. It was 1 s, and a start whose
     * page painted later than that showed an empty screen in between (QA, 1 light start of 7,
     * 1.4 s; 2026-12-04), the most noticeable thing a launch can show.
     */
    private static final long LAUNCH_SCREEN_AT_MOST_MS = 5000;

    /** The launch screen's fade into the page. */
    private static final long HAND_OVER_MS = 150;

    /** The page has shown something (ShellWebViewClient.onPageCommitVisible). Main thread. */
    private boolean pageShown;

    /** Asking the page where its start-up mark is, as it first shows. Main thread. */
    private boolean askingMark;

    /** The middle of the page's start-up mark, CSS px from the WebView's top; null without one. */
    private Float pageMark;

    private long backPressedAt;

    /** Whether the app is on screen, where the web app itself shows what is new (BackgroundCheck). */
    static boolean showing() {
        return showing;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen launchScreen = SplashScreen.installSplashScreen(this);
        ServerChoice.keepEarlierAgreements(this);
        Consent.Answer leaving = leaveServerIfAsked(getIntent());
        boolean choosing = leaving == Consent.Answer.GO;
        // A long-press shortcut's page, for the web app once it loads (ShellPlugin.load).
        Shortcuts.open(this, getIntent());
        registerPlugin(ShellPlugin.class);
        // A crash is kept for the next start, where the web app offers a report (PL-116).
        Usage.watchForCrashes(this);
        config = RuntimeConfig.load(this, ServerChoice.get(this));
        super.onCreate(savedInstanceState);
        holdLaunchScreen(launchScreen);
        if (bridge != null) {
            // The app's own background behind the page until it paints, light or dark (Capacitor's
            // backgroundColor is one color for both: a dark phone saw a light flash).
            bridge.getWebView().setBackgroundColor(ContextCompat.getColor(this, R.color.launch_background));
            ShellWebViewClient client = new ShellWebViewClient(bridge);
            bridge.setWebViewClient(client);
            checkForGate(client);
            // No stretch when pulling past the top: it moved the bottom bar too. A pull syncs instead
            // (web/src/app/sync/PullToRefresh.tsx).
            bridge.getWebView().setOverScrollMode(View.OVER_SCROLL_NEVER);
            // The WebView taking focus (showKeyboard, the window coming back) must not move the
            // page's focus to its first control: the Add task shortcut's field lost it to Filter (QA).
            bridge.getWebView().getSettings().setNeedInitialFocus(false);
            // Each page the WebView finishes loading writes its cookies to disk: the page after a
            // sign-in in the browser (the handoff redeem) or on the server's own pages carries the
            // new session, and Android would otherwise save it on its own schedule.
            bridge.addWebViewListener(new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    CookieManager.getInstance().flush();
                }
            });
        }
        keepClearOfSystemBars();
        // Every kind's channel from the start, so the phone's settings list them all (PL-115).
        Channels.ensure(this);
        // The plugins loaded in super.onCreate; one of them just made a channel nothing uses.
        Channels.dropPluginDefault(this);
        // Force-stopping the app clears its alarms; opening it again sets the check-in again, and
        // one stopped after a sign-out (or slowed by failures) starts afresh.
        BackgroundCheck.resume(this);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                back();
            }
        });
        if (choosing && bridge != null) bridge.getWebView().loadUrl(bridge.getLocalUrl() + "/connect");
        if (leaving == Consent.Answer.ASK) askToChangeServer();
    }

    /**
     * Keeps the launch screen up until the page has painted (or for {@link #LAUNCH_SCREEN_AT_MOST_MS}),
     * so a start goes from the launch screen's bird to the page's with no blank page between.
     */
    private void holdLaunchScreen(SplashScreen launchScreen) {
        long since = SystemClock.uptimeMillis();
        launchScreen.setKeepOnScreenCondition(
            () -> !pageShown && SystemClock.uptimeMillis() - since < LAUNCH_SCREEN_AT_MOST_MS);
        launchScreen.setOnExitAnimationListener(this::handOver);
    }

    /**
     * The page has shown its first paint: where its start-up mark is, for the launch screen's icon
     * to meet it (handOver), then the launch screen can go.
     */
    void pageShown() {
        if (pageShown || askingMark) return;
        WebView webView = bridge != null ? bridge.getWebView() : null;
        if (webView == null) {
            pageShown = true;
            return;
        }
        askingMark = true;
        webView.evaluateJavascript(LaunchHandOver.MARK_MIDDLE, (answer) -> {
            pageMark = LaunchHandOver.markMiddle(answer);
            pageShown = true;
        });
    }

    /**
     * The launch screen's icon meets the page's bird as the screen fades (LaunchHandOver): a current
     * page draws it in the middle of the screen, where the icon already is (LaunchPlace), so it stays
     * put; an older web build's is in the middle of the WebView, and the icon moves there. The
     * launch screen is in the window itself, not inside the bars' padding (keepClearOfSystemBars),
     * so it stays where the system drew it: padding the whole window moved it 34 px at once (Ben,
     * 0.18.0-rc.4). Before Android 12 there is no icon view.
     */
    private void handOver(SplashScreenViewProvider launchScreen) {
        View icon = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? launchScreen.getIconView() : null;
        View page = bridge != null ? bridge.getWebView() : null;
        if (icon != null && page != null) {
            int[] iconAt = new int[2];
            int[] pageAt = new int[2];
            icon.getLocationOnScreen(iconAt);
            page.getLocationOnScreen(pageAt);
            float density = getResources().getDisplayMetrics().density;
            float move = LaunchHandOver.iconMove(iconAt[1], icon.getHeight(), pageAt[1], page.getHeight(), pageMark, density);
            icon.animate().translationYBy(move).setDuration(HAND_OVER_MS).start();
        }
        launchScreen.getView().animate().alpha(0f).setDuration(HAND_OVER_MS).withEndAction(launchScreen::remove).start();
    }

    /**
     * Light or dark changed while the app is open: picked in the app (NightMode) or, on the phone's
     * own, on the phone. The bars' icons and the backgrounds behind the bars and the page follow it.
     * Capacitor's SystemBars styles the icons too, but with the light or dark it worked out at the
     * start, so a dark app kept dark icons on its dark bars.
     */
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        styleForNightMode(newConfig);
    }

    private void styleForNightMode(Configuration config) {
        boolean night = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        View root = getWindow().getDecorView();
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), root);
        bars.setAppearanceLightStatusBars(!night);
        bars.setAppearanceLightNavigationBars(!night);
        root.setBackgroundColor(ContextCompat.getColor(this, R.color.system_bars));
        if (bridge != null) bridge.getWebView().setBackgroundColor(ContextCompat.getColor(this, R.color.launch_background));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        if (CHOOSE_SERVER.equals(intent.getAction())) {
            // Ask before anything goes: recreating first would lose what the page holds (a title
            // being typed, an open editor) even when the person then cancels.
            if (changeServer(intent) == Consent.Answer.ASK) {
                askToChangeServer();
                return;
            }
            setIntent(intent);
            recreate();
            return;
        }
        Shortcuts.open(this, intent);
        super.onNewIntent(intent);
    }

    /**
     * A sign-in page in front of the server may not show as a redirect when the app comes from its
     * cache: ask the server directly, and offer to pass it (Gate).
     */
    private void checkForGate(ShellWebViewClient client) {
        String server = ServerChoice.get(this);
        if (server == null) return;
        new Thread(() -> {
            // Vouched for now by an authority installed on this phone that the person never
            // agreed to (audit A2): stop, and ask.
            if (InstalledCa.unagreed(this, server)) {
                runOnUiThread(() -> askAboutInstalledCa(server));
                return;
            }
            if (Gate.gated(this, server) && bridge != null) client.showGate(bridge.getWebView());
        }, "pecklist-gate").start();
    }

    /** Trust the installed authority for this server, or leave it for the connect page. */
    private void askAboutInstalledCa(String server) {
        if (isFinishing() || isDestroyed()) return;
        if (bridge != null) bridge.getWebView().loadUrl("about:blank");
        new AlertDialog.Builder(this)
            .setTitle(R.string.installed_ca_title)
            .setMessage(getString(R.string.installed_ca_body, server.replaceFirst("^https?://", "")))
            .setCancelable(false)
            .setPositiveButton(R.string.installed_ca_trust, (dialog, which) -> {
                ServerChoice.agreeInstalledCa(this, server);
                BackgroundCheck.resume(this);
                recreate();
            })
            .setNegativeButton(R.string.offline_other, (dialog, which) -> {
                setIntent(chooseServer(this));
                recreate();
            })
            .show();
    }

    /**
     * The "Change server" shortcut: off the server, onto the app's own connect page. It works even
     * when the server's web build is too old for the app or will not load. Data on the server stays.
     */
    private Consent.Answer leaveServerIfAsked(Intent intent) {
        if (intent == null || !CHOOSE_SERVER.equals(intent.getAction())) return null;
        Consent.Answer answer = changeServer(intent);
        setIntent(new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN));
        // Back from Recents after the process died: the launcher's intent again, asked about once already.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0 && answer == Consent.Answer.ASK) return null;
        if (answer == Consent.Answer.GO && ServerChoice.get(this) != null) {
            ServerChoice.clear(this);
            BackgroundCheck.forgetServer(this);
            Shortcuts.clear(this);
            Widgets.clear(this);
        }
        return answer;
    }

    /** Any app can send Change server (the launcher does): off a server, it asks first (Security 2026-11-19). */
    private Consent.Answer changeServer(Intent intent) {
        return Consent.toChangeServer(ServerChoice.get(this) != null, NotificationToken.carried(this, intent));
    }

    /** Change server from outside the app: on yes, as the app's own; on no, the server as it was. */
    private void askToChangeServer() {
        String server = ServerChoice.get(this);
        if (server == null || isFinishing() || isDestroyed()) return;
        new AlertDialog.Builder(this)
            .setTitle(R.string.confirm_change_title)
            .setMessage(getString(R.string.confirm_change_body, server.replaceFirst("^https?://", "")))
            .setPositiveButton(R.string.confirm_change_yes, (dialog, which) -> {
                setIntent(chooseServer(this));
                recreate();
            })
            .setNegativeButton(android.R.string.cancel, null)
            .show();
    }

    /**
     * Android 15 draws apps under the status and navigation bars. Capacitor would leave that to the
     * page's CSS on newer WebViews, which a server's older web build does not do; so the WebView is
     * kept clear of the bars here, whatever build it runs, with the app's background behind them
     * (also the theme's window background, AppTheme.NoActionBar). The content is padded, not the
     * whole window: the launch screen goes into the window as it hands over, and stays full size.
     */
    private void keepClearOfSystemBars() {
        View root = getWindow().getDecorView();
        View content = findViewById(android.R.id.content);
        root.setBackgroundColor(ContextCompat.getColor(this, R.color.system_bars));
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

    @Override
    public void onResume() {
        super.onResume();
        showing = true;
        Context app = getApplicationContext();
        new Thread(() -> {
            ReminderReceiver.retryPending(app);
            // Widget ticks a stopped process never sent (Widgets.tick).
            Widgets.sendDue(app);
            Widgets.redraw(app);
            // Camera captures left over, ten minutes on (Captures).
            Captures.sweep(app);
        }, "pecklist-pending").start();
    }

    @Override
    public void onStop() {
        // Off screen, nothing is reading a photo: the camera app's originals go, all but an empty
        // one the camera app (now on screen) has yet to write (Captures, Security M1).
        Context app = getApplicationContext();
        new Thread(() -> Captures.discard(app, true), "pecklist-captures").start();
        super.onStop();
    }

    @Override
    public void onPause() {
        showing = false;
        // Write the WebView's cookies to disk now: Android saves them on its own schedule, so the
        // session from a sign-in a few seconds ago was lost when the app was stopped or killed
        // before then, and the next start showed the sign-in page again.
        CookieManager.getInstance().flush();
        // Never checked in on this server yet: once now, so what comes from here on is news.
        BackgroundCheck.checkInOnLeaving(this);
        super.onPause();
    }

    /**
     * Back closes the app's topmost popup or steps back in it (a web build too old to answer gets
     * the WebView's own history). With nothing left to go back to, a second Back leaves the app, so
     * one press too many never does.
     */
    private void back() {
        WebView webView = bridge == null ? null : bridge.getWebView();
        if (webView == null) {
            leaveOnSecondPress();
            return;
        }
        webView.evaluateJavascript(ASK_WEB_APP, (used) -> {
            Logger.debug("PeckList", "Back: the web app answered " + used);
            if ("true".equals(used)) return;
            if ("null".equals(used) && webView.canGoBack()) webView.goBack();
            else leaveOnSecondPress();
        });
    }

    private void leaveOnSecondPress() {
        long now = SystemClock.elapsedRealtime();
        if (now - backPressedAt < BACK_AGAIN_MS) {
            backPressedAt = 0;
            moveTaskToBack(true);
            return;
        }
        backPressedAt = now;
        Toast.makeText(this, R.string.back_again, Toast.LENGTH_SHORT).show();
    }
}
