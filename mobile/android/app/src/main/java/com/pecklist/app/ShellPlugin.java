package com.pecklist.app;

import android.content.Context;
import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.text.format.DateFormat;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.browser.customtabs.CustomTabsIntent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * What the web app can ask of the Android shell (ADR-0017), as {@code PeckListShell} in
 * {@code web/src/adapters/capacitor-shell.ts}. The web build a server ships may be newer or older
 * than this shell, so methods are only ever added, and {@code info().api} says which exist.
 */
@CapacitorPlugin(
    name = "PeckListShell",
    permissions = {
        @Permission(alias = ShellPlugin.NOTIFICATIONS, strings = { Manifest.permission.POST_NOTIFICATIONS }),
        @Permission(alias = ShellPlugin.LOCAL_NETWORK, strings = { LocalNetwork.PERMISSION }),
    }
)
public class ShellPlugin extends Plugin {

    /**
     * Bumped when a method is added; the web app checks it before calling a newer one. Since 0.13.0:
     * 10 brought both notification channels and scheduleReminders' keep (they shipped together in
     * 0.14.0, so a shell at 10 has both), 11 setShortcuts and showKeyboard, 12 setWidgetTasks, 13
     * takeAddText, 14 saveSignIn, 15 setLanguage, 16 the native store (storeLoad and the rest), 17
     * setClock, 18 the whole store in one read (WholeStoreRead, not a plugin method), 19
     * discardCaptures, 20 setTheme, 21 allowLocalNetwork. The next method is 22.
     */
    private static final int API = 21;

    static final String NOTIFICATIONS = "notifications";

    /** Android 17's permission for a server on the local network (LocalNetwork). */
    static final String LOCAL_NETWORK = "localNetwork";

    private final ExecutorService network = Executors.newSingleThreadExecutor();

    /**
     * Every native store call, one at a time and in the order the page made them: saves keep their
     * order, and a load after a save sees it. Capacitor hands calls over one at a time too, but
     * this does not lean on that.
     */
    private final ExecutorService storeCalls = Executors.newSingleThreadExecutor();

    private NativeStore nativeStore;

    /** A provider page an older server must show in the WebView itself: let it through once. */
    private volatile String passThrough;

    /**
     * Until when a provider runs in the WebView (an older server): its own pages, on other sites,
     * stay in the WebView too, or Android would open them in the browser, which would then be the
     * one signed in. Ends when the provider sends the WebView back to the server.
     */
    private static volatile long providerInWebViewUntil;

    /** Whether outside pages stay in the WebView just now (a provider or gate signing in there). */
    static boolean lettingThrough() {
        return System.currentTimeMillis() < providerInWebViewUntil;
    }

    private static final long PROVIDER_IN_WEBVIEW_MS = 10 * 60 * 1000;

    /** The shell's counts since the last ask, and the permission states (PL-116). */
    @PluginMethod
    public void usage(PluginCall call) {
        try {
            JSObject result = new JSObject();
            result.put("counts", Usage.countsOnly(Usage.takeCounts(getContext())));
            result.put("permissions", Usage.permissions(getContext()));
            call.resolve(result);
        } catch (org.json.JSONException error) {
            call.reject(error.getMessage());
        }
    }

    /** The crash since the last start, if any (kind and stack), used up by asking (PL-116). */
    @PluginMethod
    public void lastCrash(PluginCall call) {
        org.json.JSONObject crash = Usage.takeCrash(getContext());
        JSObject result = new JSObject();
        try {
            result.put("crash", crash == null ? JSONObject.NULL : JSObject.fromJSONObject(crash));
        } catch (org.json.JSONException error) {
            result.put("crash", JSONObject.NULL);
        }
        call.resolve(result);
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject result = new JSObject();
        result.put("api", API);
        String server = ServerChoice.get(getContext());
        // JSONObject drops a null value; standalone must read as server: null, not a missing key.
        result.put("server", server == null ? JSONObject.NULL : server);
        result.put("version", versionName());
        result.put("choseStandalone", ServerChoice.choseStandalone(getContext()));
        // Api 9: which build (Distribution), so the web app follows Google Play's rules in the Play one. Api 9
        // also passes fresh=1 on from a provider's sign-in to the hand-off (NativeSignIn).
        result.put("distribution", Distribution.NAME);
        // Which app installed this one (Installer): an F-Droid client updates the app itself, so the
        // web app shows no update notice of its own. An answer, not a method, so no new api level;
        // an older shell leaves it out.
        String installer = Installer.of(getContext());
        result.put("installer", installer == null ? JSONObject.NULL : installer);
        String requestedBy = Installer.requestedBy(getContext());
        result.put("installRequestedBy", requestedBy == null ? JSONObject.NULL : requestedBy);
        // Api 17: the phone's own 12/24-hour setting, which an automatic clock follows on the phone,
        // ahead of the language's (Clock).
        result.put("clock24", DateFormat.is24HourFormat(getContext()));
        // Whether the phone has a camera, for the web app's camera button (Captures). An answer, not
        // a method, so no new api level; an older shell leaves it out.
        result.put("camera", getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY));
        call.resolve(result);
    }

    /**
     * Whether an address is a PeckList server; resolves with the origin it answers on. An address
     * typed without a scheme is tried with https first, then plain http (a server on a home
     * network often has no certificate); the web app warns before using an http one.
     */
    @PluginMethod
    public void checkServer(PluginCall call) {
        String typed = call.getString("url", "");
        String origin = ServerChoice.normalize(typed);
        if (origin == null) {
            call.reject("not an address", "invalid");
            return;
        }
        network.execute(() -> {
            // Android 17: a server on the local network is out of reach until the person allows
            // it, so ask now, when they have just entered one and can see why (LocalNetwork).
            if (LocalNetwork.blocked(getContext(), origin)) {
                getActivity().runOnUiThread(() -> requestPermissionForAlias(LOCAL_NETWORK, call, "localNetworkAnswered"));
                return;
            }
            check(call, typed, origin);
        });
    }

    @PermissionCallback
    private void localNetworkAnswered(PluginCall call) {
        String typed = call.getString("url", "");
        String origin = ServerChoice.normalize(typed);
        if (getPermissionState(LOCAL_NETWORK) != PermissionState.GRANTED) {
            JSObject where = new JSObject();
            where.put("url", origin);
            call.reject("the local network is not allowed", "local-network", where);
            return;
        }
        network.execute(() -> check(call, typed, origin));
    }

    /** The check itself, off the main thread. */
    private void check(PluginCall call, String typed, String origin) {
        boolean schemeTyped = typed.contains("://");
        // Where the answer came from: the https try, or the plain http one after it.
        String[] tried = { origin };
        try {
            ServerCheck.Result result;
            try {
                result = checkWithCertificate(origin);
            } catch (ServerCheck.Failure failure) {
                if (schemeTyped || failure.code.equals("certificate") || failure.code.equals("gated")
                    || failure.code.equals("installed-ca")) throw failure;
                String plain = ServerChoice.normalize("http://" + typed.trim());
                try {
                    result = ServerCheck.check(getContext(), plain);
                } catch (ServerCheck.Failure second) {
                    // Plain http got further (a server, or a sign-in page in front of one): say that.
                    if (second.code.equals("unreachable")) throw failure;
                    tried[0] = plain;
                    throw second;
                }
            }
            JSObject answer = new JSObject();
            answer.put("url", result.origin);
            answer.put("info", JSObject.fromJSONObject(result.info));
            call.resolve(answer);
        } catch (ServerCheck.Failure failure) {
            JSObject where = new JSObject();
            where.put("url", failure.origin != null ? failure.origin : tried[0]);
            call.reject(failure.getMessage(), failure.code, where);
        } catch (Exception error) {
            call.reject(String.valueOf(error.getMessage()), "unreachable");
        }
    }

    /**
     * Api 21: let the app reach the local network (Android 17, LocalNetwork), from the connect
     * page and the offline page once it was refused. Android asks again while it still will; after
     * that, its settings page for this app opens, where the person turns it on. Resolves with
     * {@code granted}.
     */
    @PluginMethod
    public void allowLocalNetwork(PluginCall call) {
        if (!LocalNetwork.enforced(getContext()) || LocalNetwork.granted(getContext())) {
            call.resolve(new JSObject().put("granted", true));
            return;
        }
        askedBefore = androidx.core.app.ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), LocalNetwork.PERMISSION);
        requestPermissionForAlias(LOCAL_NETWORK, call, "localNetworkAllowed");
    }

    /** Whether Android was still willing to ask when allowLocalNetwork last asked. */
    private volatile boolean askedBefore;

    @PermissionCallback
    private void localNetworkAllowed(PluginCall call) {
        boolean granted = getPermissionState(LOCAL_NETWORK) == PermissionState.GRANTED;
        // Android did not ask this time and will not again: only its settings can turn it on now.
        // Not after a no the person has just given to Android's own question (the second no is
        // the one that ends the asking): that would answer a refusal by opening settings.
        if (!granted && !askedBefore && !androidx.core.app.ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), LocalNetwork.PERMISSION)) {
            getContext().startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                .setData(Uri.parse("package:" + getContext().getPackageName()))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
        call.resolve(new JSObject().put("granted", granted));
    }

    /**
     * Use this server from now on: the app restarts on it. {@code plainHttp} and {@code installedCa}
     * say what the person agreed to on the connect page (api 8, audit A2). A server's page gets the
     * app's own dialog first (audit A4); a no rejects with "cancelled".
     */
    @PluginMethod
    public void connect(PluginCall call) {
        String origin = ServerChoice.normalize(call.getString("url"));
        if (origin == null) {
            call.reject("not an address", "invalid");
            return;
        }
        boolean plain = origin.startsWith("http://");
        boolean installedCa = Boolean.TRUE.equals(call.getBoolean("installedCa", false));
        boolean plainAgreed = Boolean.TRUE.equals(call.getBoolean("plainHttp", false));
        switch (Consent.toConnect(ServerChoice.get(getContext()) != null, plain, plainAgreed)) {
            case REFUSE_PLAIN:
                call.reject("plain http was not agreed to", "plain-http");
                return;
            case ASK:
                String message = getContext().getString(R.string.confirm_connect_body, hostOf(origin)) +
                    (plain ? "\n\n" + getContext().getString(R.string.confirm_connect_plain) : "") +
                    (installedCa ? "\n\n" + getContext().getString(R.string.confirm_connect_installed_ca) : "");
                // A no reloads the page: a server's web build from before api 8 waits on
                // "Connecting..." for good otherwise.
                confirm(call, R.string.confirm_connect_title, message, R.string.confirm_connect_yes,
                    () -> moveTo(call, origin, plain, installedCa), () -> getBridge().getWebView().reload());
                return;
            default:
                moveTo(call, origin, plain, installedCa);
        }
    }

    private void moveTo(PluginCall call, String origin, boolean plain, boolean installedCa) {
        // Another server: a certificate picked for the last one is not offered to it.
        // One picked for this one while it was checked stays: it used to go too, and the person was
        // asked a second time.
        boolean another = !origin.equals(ServerChoice.get(getContext()));
        if (another) ClientCert.forgetAllBut(getContext(), origin);
        // Nor do the last one's reminders go off here: they rang for tasks this server never had,
        // and their buttons would have been sent to it (2026-12-24 review).
        if (another) Reminders.forgetAll(getContext());
        if (plain) ServerChoice.agreePlain(getContext(), origin);
        if (installedCa) ServerChoice.agreeInstalledCa(getContext(), origin);
        ServerChoice.set(getContext(), origin);
        BackgroundCheck.forgetServer(getContext());
        Shortcuts.clear(getContext());
        Widgets.clear(getContext());
        call.resolve();
        restart();
    }

    /** Back to the app on its own (standalone): the app restarts without a server. Asked first on a server's page (audit A4). */
    @PluginMethod
    public void disconnect(PluginCall call) {
        String server = ServerChoice.get(getContext());
        if (Consent.toDisconnect(server != null) == Consent.Answer.ASK) {
            confirm(call, R.string.confirm_disconnect_title,
                getContext().getString(R.string.confirm_disconnect_body, hostOf(server)),
                R.string.confirm_disconnect_yes, () -> leave(call), () -> {});
            return;
        }
        leave(call);
    }

    private void leave(PluginCall call) {
        ServerChoice.chooseStandalone(getContext());
        BackgroundCheck.forgetServer(getContext());
        Shortcuts.clear(getContext());
        Widgets.clear(getContext());
        ClientCert.forget(getContext());
        Reminders.forgetAll(getContext());
        call.resolve();
        restart();
    }

    /** One question at a time: a page asking again while one is open gets a no. */
    private volatile boolean asking;

    /** The app's own dialog, which no page can answer: yes runs {@code onYes}; anything else rejects, then runs {@code onNo}. */
    private void confirm(PluginCall call, int title, String message, int yes, Runnable onYes, Runnable onNo) {
        android.app.Activity activity = getActivity();
        if (activity == null || asking) {
            call.reject("not asked", "cancelled");
            return;
        }
        asking = true;
        activity.runOnUiThread(() -> new androidx.appcompat.app.AlertDialog.Builder(activity)
            .setTitle(title)
            .setMessage(message)
            .setPositiveButton(yes, (dialog, which) -> onYes.run())
            .setNegativeButton(android.R.string.cancel, (dialog, which) -> {
                call.reject("cancelled", "cancelled");
                onNo.run();
            })
            .setOnCancelListener((dialog) -> {
                call.reject("cancelled", "cancelled");
                onNo.run();
            })
            .setOnDismissListener((dialog) -> asking = false)
            .show());
    }

    private static String hostOf(String origin) {
        return origin.replaceFirst("^https?://", "");
    }

    /**
     * Api 3: past a sign-in page in front of the server (Gate). In a browser tab, where passkeys
     * work, by default; {@code inApp} signs in to it in the WebView instead (a gate without passkeys,
     * or a server too old for the tab's way back).
     */
    @PluginMethod
    public void passGate(PluginCall call) {
        String server = ServerChoice.get(getContext());
        if (server == null) {
            call.reject("no server", "invalid");
            return;
        }
        String link = call.getString("link");
        if (link != null && !link.trim().isEmpty()) {
            // A share link (Pangolin): the gate answers its first load with its session cookie and
            // sends the WebView on to the server, which is then open to it like to a browser.
            String given = link.trim();
            String host = Uri.parse(given).getHost();
            if (host == null || !host.equalsIgnoreCase(Uri.parse(server).getHost())) {
                call.reject("the link is for another server", "invalid");
                return;
            }
            call.resolve();
            providerInWebViewUntil = System.currentTimeMillis() + PROVIDER_IN_WEBVIEW_MS;
            getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(given));
            return;
        }
        call.resolve();
        if (Boolean.TRUE.equals(call.getBoolean("inApp", false))) {
            providerInWebViewUntil = System.currentTimeMillis() + PROVIDER_IN_WEBVIEW_MS;
            getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(server + "/"));
            return;
        }
        network.execute(() -> {
            try {
                Uri tab = Gate.start(getContext(), server);
                getActivity().runOnUiThread(() -> openTab(tab));
            } catch (Exception error) {
                Logger.warn("PeckList: could not start passing the gate: " + error);
            }
        });
    }

    /** Api 3: off the server and onto the app's own connect page (the offline page's "Use another server"). */
    @PluginMethod
    public void chooseServer(PluginCall call) {
        call.resolve();
        getActivity().runOnUiThread(() -> {
            getActivity().setIntent(MainActivity.chooseServer(getContext()));
            getActivity().recreate();
        });
    }

    /**
     * Api 5: Android's notification settings for this app, where each channel (Reminders, Constant
     * reminders, Assignments and dibs, Shares, Comments and mentions) has its own sound, vibration
     * and on or off. PL-115's "Manage on the phone".
     */
    @PluginMethod
    public void notificationSettings(PluginCall call) {
        Channels.ensure(getContext());
        Intent intent = new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
        } catch (android.content.ActivityNotFoundException missing) {
            // A phone without that screen: the app's own details page has the notification switch.
            getContext().startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                .setData(Uri.parse("package:" + getContext().getPackageName()))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
        call.resolve();
    }

    /**
     * Api 10: each channel's on or off by kind ({channels: {reminders, constant, assignments, shares,
     * comments}}), and the kinds switched on the phone since the last ask ({changed}), which the web
     * app carries into its synced switches (PL-115). Asking takes the changes.
     */
    @PluginMethod
    public void notificationChannels(PluginCall call) {
        try {
            call.resolve(JSObject.fromJSONObject(Channels.answer(getContext())));
        } catch (JSONException error) {
            call.reject(error.getMessage());
        }
    }

    /**
     * Api 10: one kind's channel in Android's settings ({kind}), where its on or off, sound and
     * vibration are. An unknown kind, or Android before 8, gets the app's notification settings.
     */
    @PluginMethod
    public void openNotificationChannel(PluginCall call) {
        Channels.ensure(getContext());
        String id = Channels.idOf(call.getString("kind", ""));
        if (id == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            notificationSettings(call);
            return;
        }
        Intent intent = new Intent(android.provider.Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
            .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
            .putExtra(android.provider.Settings.EXTRA_CHANNEL_ID, id)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException missing) {
            notificationSettings(call);
        }
    }

    /**
     * Api 11: the lists the launcher's long-press menu offers ({lists: [{id, name}]}, the one
     * opened last first); an empty list clears them, as after signing out (Shortcuts).
     */
    @PluginMethod
    public void setShortcuts(PluginCall call) {
        try {
            Shortcuts.setLists(getContext(), call.getArray("lists", new com.getcapacitor.JSArray()));
            call.resolve();
        } catch (JSONException | RuntimeException error) {
            call.reject("bad shortcuts: " + error.getMessage(), "invalid");
        }
    }

    /**
     * Api 12: the tasks the home-screen widgets show ({asOf, tasks}, from the web app's
     * widgetFeed); {signedOut: true} leaves them asking to open the app (Widgets).
     */
    @PluginMethod
    public void setWidgetTasks(PluginCall call) {
        try {
            Widgets.setTasks(getContext(), call.getData());
            call.resolve();
        } catch (JSONException | RuntimeException error) {
            call.reject("bad widget tasks: " + error.getMessage(), "invalid");
        }
    }

    /**
     * Api 13: text for a new task from outside the app (shared, selected, sent or spoken;
     * AddTextActivity), once, as {text}; none when there is nothing waiting. The add field shows it
     * for the person to check and add.
     */
    @PluginMethod
    public void takeAddText(PluginCall call) {
        JSObject result = new JSObject();
        String text = AddText.take(System.currentTimeMillis());
        if (text != null) result.put("text", text);
        call.resolve(result);
    }

    /**
     * Api 14: the WebView's cookies written to disk now. The web app asks as soon as an account is
     * signed in (web/src/app/native/saveSignIn.ts): Android saves them on its own schedule, so a
     * sign-in only seconds old was lost when the app was stopped before then.
     */
    @PluginMethod
    public void saveSignIn(PluginCall call) {
        android.webkit.CookieManager.getInstance().flush();
        call.resolve();
    }

    /**
     * Api 19: the camera app's original photos deleted, once the web app has re-encoded the one it
     * attaches (web/src/app/attachments/AttachButtons.tsx); they may carry where they were taken
     * (Captures, Security M1).
     */
    @PluginMethod
    public void discardCaptures(PluginCall call) {
        Context app = getContext().getApplicationContext();
        new Thread(() -> {
            Captures.discard(app, false);
            call.resolve();
        }, "pecklist-captures").start();
    }

    /**
     * Api 15: the language picked in the app's Settings, for the phone's own text too (notification
     * actions and channels, widgets); null or none is automatic, the phone's languages (PL-148,
     * web/src/app/native/nativeLanguage.ts). Resolves once it is switched.
     */
    @PluginMethod
    public void setLanguage(PluginCall call) {
        String tag = Languages.tagOf(call.getString("language"));
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            Languages.change(getContext(), tag);
            call.resolve();
        });
    }

    /**
     * Api 17: the clock the app reads times on (Settings &gt; Dates, schema 22), for the phone's own
     * screens too: snooze and the widgets (Clock, web/src/app/native/nativeClock.ts). Null: the
     * phone's own 12/24-hour setting, read each time (Automatic, which on a phone is that setting
     * ahead of the language's). The widgets redraw when
     * it changes.
     */
    @PluginMethod
    public void setClock(PluginCall call) {
        // Missing is a mistake; null is the phone's own.
        if (!call.getData().has("twentyFour")) {
            call.reject("twentyFour is required");
            return;
        }
        Boolean twentyFour = call.getData().isNull("twentyFour") ? null : call.getBoolean("twentyFour");
        if (Clock.set(getContext(), twentyFour)) Widgets.redraw(getContext());
        call.resolve();
    }

    /**
     * Api 20: light, dark or the phone's own ("system"), as picked in the app's Settings, for what
     * Android draws before the page: the next launch screen, the window and the WebView behind the
     * page (NightMode, web/src/app/native/nativeTheme.ts). Resolves once it is switched.
     */
    @PluginMethod
    public void setTheme(PluginCall call) {
        String mode = call.getString("mode");
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            NightMode.set(getContext(), mode);
            call.resolve();
        });
    }

    /**
     * Api 11: the keyboard up for the field the page just focused. A WebView raises it only for a
     * tap, so the Add task shortcut's focused field would wait for one otherwise.
     */
    @PluginMethod
    public void showKeyboard(PluginCall call) {
        android.webkit.WebView web = getBridge().getWebView();
        android.app.Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        Runnable show = () -> raiseKeyboard(activity, web, 0);
        web.post(() -> {
            if (web.hasWindowFocus()) {
                show.run();
                return;
            }
            // Coming back from the launcher, the window gets its focus a moment later, and asking
            // for the keyboard before then does nothing (QA: a field already focused stayed without
            // one). Ask once it has, within a few seconds, so a late focus raises no surprise keyboard.
            // The observer it was added to is the one it comes off: the view's own can be a new one
            // by then (the activity recreated), and a dead observer throws on removal (Dev 1).
            android.view.ViewTreeObserver observer = web.getViewTreeObserver();
            android.view.ViewTreeObserver.OnWindowFocusChangeListener[] waiting =
                new android.view.ViewTreeObserver.OnWindowFocusChangeListener[1];
            Runnable stop = () -> {
                if (observer.isAlive()) observer.removeOnWindowFocusChangeListener(waiting[0]);
            };
            waiting[0] = hasFocus -> {
                if (!hasFocus) return;
                stop.run();
                show.run();
            };
            observer.addOnWindowFocusChangeListener(waiting[0]);
            web.postDelayed(stop, KEYBOARD_WAIT_MS);
        });
        call.resolve();
    }

    /**
     * Ask for the keyboard, then look whether it came, and ask again a few times if not. Started
     * from a home-screen widget with the field already focused, the first ask often went unanswered
     * (QA: 4 of 7 warm widget-bar starts, against none from the long-press shortcut, which sends the
     * same page). The window has its focus by then. The cause is not confirmed: the guess is that the
     * keyboard is not yet connected to the field, which kept its focus throughout, so the ask lands
     * on nothing; so a retry restarts the field's input connection first. It stops once the keyboard
     * has shown, so one the person then puts away stays away, and after KEYBOARD_TRIES, so a page
     * that moved on gets no late keyboard.
     */
    private static void raiseKeyboard(android.app.Activity activity, android.webkit.WebView web, int attempt) {
        if (activity.isFinishing() || !web.isAttachedToWindow()) return;
        androidx.core.view.WindowInsetsCompat insets = androidx.core.view.ViewCompat.getRootWindowInsets(web);
        if (attempt > 0 && insets != null && insets.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime())) return;
        if (attempt >= KEYBOARD_TRIES) return;
        if (web.hasWindowFocus()) {
            web.requestFocus();
            if (attempt > 0) {
                android.view.inputmethod.InputMethodManager input =
                    (android.view.inputmethod.InputMethodManager) activity.getSystemService(Context.INPUT_METHOD_SERVICE);
                if (input != null) {
                    input.restartInput(web);
                    input.showSoftInput(web, 0);
                }
            }
            androidx.core.view.WindowCompat.getInsetsController(activity.getWindow(), web)
                .show(androidx.core.view.WindowInsetsCompat.Type.ime());
        }
        web.postDelayed(() -> raiseKeyboard(activity, web, attempt + 1), KEYBOARD_RETRY_MS);
    }

    /** One native store call's work, given the namespace it may use. */
    private interface StoreWork {
        void run(NativeStore store, String ns, PluginCall call) throws Exception;
    }

    /**
     * Runs a native store call (api 16, PL-070) on {@link #storeCalls}, in the namespace of the
     * origin the page sent, once {@link NativeStore#namespace} allows it; refused ("refused")
     * otherwise.
     */
    private void store(PluginCall call, StoreWork work) {
        storeCalls.execute(() -> {
            try {
                String ns = NativeStore.namespace(call.getString("origin"), currentUrl(), getBridge().getLocalUrl(),
                    ServerChoice.get(getContext()));
                if (ns == null) {
                    call.reject("not this page's storage", "refused");
                    return;
                }
                if (nativeStore == null) nativeStore = new NativeStore(getContext());
                work.run(nativeStore, ns, call);
            } catch (Exception failed) {
                call.reject("storage failed: " + failed.getMessage(), "failed", failed);
            }
        });
    }

    /**
     * Api 18: the whole native store for a page on {@code origin} ({@link NativeStore#whole}), or
     * null to refuse it. Read on {@link #storeCalls} in turn with the page's other store calls, so it
     * sees every save before it, and against the WebView's address as it is handled, as they are.
     * Called by {@link ShellWebViewClient} off the UI thread.
     */
    byte[] wholeStore(String origin) throws Exception {
        return storeCalls.submit(() -> {
            String ns = NativeStore.namespace(origin, currentUrl(), getBridge().getLocalUrl(),
                ServerChoice.get(getContext()));
            if (ns == null) return null;
            if (nativeStore == null) nativeStore = new NativeStore(getContext());
            return nativeStore.whole(ns);
        }).get(30, java.util.concurrent.TimeUnit.SECONDS);
    }

    /**
     * The WebView's address now, read on the UI thread (WebView is not safe to use off it). A UI
     * thread too busy to answer in time fails the call ("failed"), unlike a refusal.
     */
    private String currentUrl() throws InterruptedException, java.util.concurrent.TimeoutException {
        android.webkit.WebView web = getBridge().getWebView();
        java.util.concurrent.atomic.AtomicReference<String> url = new java.util.concurrent.atomic.AtomicReference<>();
        java.util.concurrent.CountDownLatch read = new java.util.concurrent.CountDownLatch(1);
        web.post(() -> {
            url.set(web.getUrl());
            read.countDown();
        });
        if (!read.await(5, java.util.concurrent.TimeUnit.SECONDS)) {
            throw new java.util.concurrent.TimeoutException("the WebView did not say where it is");
        }
        return url.get();
    }

    /** Pairs of strings ([key, value]) from the page; a null value stays null. */
    private static java.util.List<String[]> pairs(com.getcapacitor.JSArray array) throws JSONException {
        java.util.List<String[]> pairs = new java.util.ArrayList<>();
        if (array == null) return pairs;
        for (int index = 0; index < array.length(); index++) {
            org.json.JSONArray pair = array.getJSONArray(index);
            pairs.add(new String[] { pair.getString(0), pair.isNull(1) ? null : pair.getString(1) });
        }
        return pairs;
    }

    /**
     * Api 16: a page of the workspace ({origin, after?, budget?}): {header, rows: [[key, json]],
     * next}. The header comes on the first page (no {@code after}), null when nothing is saved.
     */
    @PluginMethod
    public void storeLoad(PluginCall call) {
        store(call, (store, ns, c) -> {
            Integer budget = c.getInt("budget");
            NativeStore.Page page = store.load(ns, c.getString("after"),
                budget == null ? NativeStore.PAGE_BYTES : Math.min(budget, NativeStore.PAGE_BYTES * 2));
            com.getcapacitor.JSArray rows = new com.getcapacitor.JSArray();
            for (String[] row : page.rows) rows.put(new org.json.JSONArray().put(row[0]).put(row[1]));
            JSObject result = new JSObject();
            result.put("header", page.header == null ? JSONObject.NULL : page.header);
            result.put("rows", rows);
            result.put("next", page.next == null ? JSONObject.NULL : page.next);
            c.resolve(result);
        });
    }

    /**
     * Api 16: a save, or a chunk of one ({origin, puts: [[key, json]], deletes: [key], header?,
     * replace?, stage?, commit?, staged?}), in one transaction (NativeStore.save).
     */
    @PluginMethod
    public void storeSave(PluginCall call) {
        store(call, (store, ns, c) -> {
            NativeStore.Save save = new NativeStore.Save();
            save.stage = c.getString("stage");
            save.commit = save.stage == null || Boolean.TRUE.equals(c.getBoolean("commit", false));
            save.replace = Boolean.TRUE.equals(c.getBoolean("replace", false));
            save.staged = c.getInt("staged", 0);
            save.header = c.getString("header");
            for (String[] put : pairs(c.getArray("puts"))) {
                if (put[1] == null) throw new JSONException("an entity without a value");
                save.puts.add(put);
            }
            com.getcapacitor.JSArray deletes = c.getArray("deletes");
            if (deletes != null) for (int index = 0; index < deletes.length(); index++) save.deletes.add(deletes.getString(index));
            store.save(ns, save);
            c.resolve();
        });
    }

    /** Api 16: the workspace gone ({origin}); backups and metadata stay. */
    @PluginMethod
    public void storeClear(PluginCall call) {
        store(call, (store, ns, c) -> {
            store.clear(ns);
            c.resolve();
        });
    }

    /** Api 16: a backup or metadata value ({origin, key}): {json}, null when none. */
    @PluginMethod
    public void storeGet(PluginCall call) {
        store(call, (store, ns, c) -> {
            String key = c.getString("key");
            if (key == null) throw new JSONException("no key");
            String json = store.get(ns, key);
            JSObject result = new JSObject();
            result.put("json", json == null ? JSONObject.NULL : json);
            c.resolve(result);
        });
    }

    /** Api 16: sets each backup or metadata key ({origin, entries: [[key, json or null]]}), together. */
    @PluginMethod
    public void storePut(PluginCall call) {
        store(call, (store, ns, c) -> {
            store.put(ns, pairs(c.getArray("entries")));
            c.resolve();
        });
    }

    /** Api 16: the backup and metadata keys that start with a prefix ({origin, prefix}): {keys}. */
    @PluginMethod
    public void storeKeys(PluginCall call) {
        store(call, (store, ns, c) -> {
            com.getcapacitor.JSArray keys = new com.getcapacitor.JSArray();
            for (String key : store.keys(ns, c.getString("prefix", ""))) keys.put(key);
            JSObject result = new JSObject();
            result.put("keys", keys);
            c.resolve(result);
        });
    }

    /** Api 16: everything kept for this origin ({origin}): signing out. */
    @PluginMethod
    public void storeWipe(PluginCall call) {
        store(call, (store, ns, c) -> {
            store.wipe(ns);
            c.resolve();
        });
    }

    /** How long showKeyboard waits for the window's focus. */
    private static final long KEYBOARD_WAIT_MS = 3000;

    /** How many times showKeyboard asks, and how far apart: about a second and a half in all. */
    private static final int KEYBOARD_TRIES = 6;
    private static final long KEYBOARD_RETRY_MS = 250;

    /** Where the tasks handed over on connecting wait (app-private storage). */
    private static final String CARRIED = "carried.json";

    /**
     * Api 6: the phone's own tasks ("this device only"), kept for the server it is connecting to.
     * Only that server's page gets them back ({@link #carried}), so a server chosen later cannot.
     */
    @PluginMethod
    public void carry(PluginCall call) {
        String data = call.getString("data");
        String server = call.getString("server");
        if (data == null || server == null) {
            call.reject("nothing to keep", "invalid");
            return;
        }
        try {
            JSONObject kept = new JSONObject();
            kept.put("server", server);
            kept.put("data", data);
            try (java.io.FileOutputStream out = getContext().openFileOutput(CARRIED, Context.MODE_PRIVATE)) {
                out.write(kept.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
            call.resolve();
        } catch (JSONException | java.io.IOException failed) {
            call.reject("could not keep the tasks", "failed", failed);
        }
    }

    /** Api 6: the handed-over tasks, when the app is on the server they were kept for. */
    @PluginMethod
    public void carried(PluginCall call) {
        JSObject result = new JSObject();
        java.io.File file = new java.io.File(getContext().getFilesDir(), CARRIED);
        String server = ServerChoice.get(getContext());
        if (file.exists() && server != null) {
            try (java.io.FileInputStream in = new java.io.FileInputStream(file);
                 java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int read;
                while ((read = in.read(buffer)) != -1) bytes.write(buffer, 0, read);
                JSONObject kept = new JSONObject(bytes.toString("UTF-8"));
                if (server.equalsIgnoreCase(kept.optString("server"))) result.put("data", kept.optString("data"));
            } catch (JSONException | java.io.IOException unreadable) {
                Logger.warn("PeckList", "handed-over tasks unreadable: " + unreadable.getMessage());
            }
        }
        call.resolve(result);
    }

    /** Api 6: forget the handed-over tasks. */
    @PluginMethod
    public void clearCarried(PluginCall call) {
        new java.io.File(getContext().getFilesDir(), CARRIED).delete();
        call.resolve();
    }

    /** Api 2: the background check-in (BackgroundCheck): on or off, how often, and whether Android lets it run. */
    @PluginMethod
    public void backgroundCheck(PluginCall call) {
        call.resolve(BackgroundCheck.state(getContext()));
    }

    /** Api 2: turn the check-in on or off ({@code enabled}), or check every {@code minutes}. */
    @PluginMethod
    public void setBackgroundCheck(PluginCall call) {
        BackgroundCheck.change(getContext(), call.getBoolean("enabled"), call.getInt("minutes"));
        call.resolve(BackgroundCheck.state(getContext()));
    }

    /** Api 2: Android's dialog to let PeckList run in the background; resolves once it closes. */
    @PluginMethod
    public void allowBackground(PluginCall call) {
        boolean askedBefore = BackgroundCheck.asked(getContext());
        BackgroundCheck.markAsked(getContext());
        boolean pressed = Boolean.TRUE.equals(call.getBoolean("pressed", false));
        if (BackgroundCheck.unrestricted(getContext())
            || !BackgroundCheck.opensSettings(Distribution.isPlay(), pressed, askedBefore)) {
            call.resolve(BackgroundCheck.state(getContext()));
            return;
        }
        try {
            startActivityForResult(call, BackgroundCheck.askToRunInBackground(getContext()), "backgroundAnswered");
        } catch (ActivityNotFoundException error) {
            // Some phones have no such dialog: their battery settings are the only way.
            call.resolve(BackgroundCheck.state(getContext()));
        }
    }

    @ActivityCallback
    private void backgroundAnswered(PluginCall call, ActivityResult result) {
        if (call != null) call.resolve(BackgroundCheck.state(getContext()));
    }

    /** Api 9: whether reminders can go off at the exact minute, and whether there is a page to allow it ({allowed, canAsk}). */
    @PluginMethod
    public void exactAlarms(PluginCall call) {
        call.resolve(ExactAlarms.state(getContext()));
    }

    /** Api 9: Android's page to allow exact alarms (the Play build, Android 14 and up); resolves once it closes. */
    @PluginMethod
    public void allowExactAlarms(PluginCall call) {
        if (!ExactAlarms.canAsk(Build.VERSION.SDK_INT, ExactAlarms.allowed(getContext()))) {
            call.resolve(ExactAlarms.state(getContext()));
            return;
        }
        try {
            startActivityForResult(call, ExactAlarms.allowPage(getContext()), "exactAlarmsAnswered");
        } catch (ActivityNotFoundException error) {
            call.resolve(ExactAlarms.state(getContext()));
        }
    }

    @ActivityCallback
    private void exactAlarmsAnswered(PluginCall call, ActivityResult result) {
        if (ExactAlarms.allowed(getContext())) {
            // CheckReceiver does this too, on Android's broadcast; at once is sooner.
            Reminders.restore(getContext());
            BackgroundCheck.schedule(getContext());
        }
        if (call != null) call.resolve(ExactAlarms.state(getContext()));
    }

    /**
     * A provider sign-in or link started in the WebView goes to a Custom Tab instead, when the
     * server has the pages for it ({@code appSignIn} in its info). An older server does not: the
     * provider then runs in the WebView, as before the app had tabs.
     */
    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        String address = url.toString();
        if (address.equals(passThrough)) {
            passThrough = null;
            return null;
        }
        String server = ServerChoice.get(getContext());
        if (System.currentTimeMillis() < providerInWebViewUntil && ("https".equals(url.getScheme()) || "http".equals(url.getScheme()))) {
            if (!ServerChoice.sameOrigin(server, address)) return false;
            providerInWebViewUntil = 0;
        }
        String provider = NativeSignIn.providerOf(server, url);
        if (provider != null) {
            network.execute(() -> {
                if (!appSignIn(getContext(), server)) {
                    inWebView(address);
                    return;
                }
                NativeSignIn.Start start = NativeSignIn.start(getContext(), server, url, provider);
                getActivity().runOnUiThread(() -> openTab(start.handoff));
            });
            return true;
        }
        String linking = NativeLink.providerOf(server, url);
        if (linking != null) {
            network.execute(() -> {
                if (!appSignIn(getContext(), server)) {
                    inWebView(address);
                    return;
                }
                try {
                    Uri tab = NativeLink.start(getContext(), server, linking);
                    getActivity().runOnUiThread(() -> openTab(tab));
                } catch (Exception error) {
                    Logger.warn("PeckList: could not start linking " + linking + ": " + error.getMessage());
                    String failed = server + "/settings?link=failed";
                    getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(failed));
                }
            });
            return true;
        }
        return null;
    }

    /**
     * The server check; when the TLS handshake fails other than on trust (a proxy wanting a client
     * certificate, R-FB-158), the person picks one from Android's store and it is tried once more.
     */
    private ServerCheck.Result checkWithCertificate(String origin) throws ServerCheck.Failure {
        try {
            return ServerCheck.check(getContext(), origin);
        } catch (ServerCheck.Failure failure) {
            if (!failure.tls || !origin.startsWith("https://") || getActivity() == null) throw failure;
            android.net.Uri address = android.net.Uri.parse(origin);
            int port = address.getPort() == -1 ? 443 : address.getPort();
            if (!ClientCert.pick(getActivity(), address.getHost(), port)) throw failure;
            return ServerCheck.check(getContext(), origin);
        }
    }

    /** Whether the server has the app's sign-in pages. Network: call off the main thread. */
    private static boolean appSignIn(Context context, String server) {
        try {
            return ServerCheck.check(context, server).info.optBoolean("appSignIn", false);
        } catch (Exception error) {
            Logger.warn("PeckList: could not ask " + server + " about app sign-in: " + error.getMessage());
            return false;
        }
    }

    private void inWebView(String address) {
        passThrough = address;
        providerInWebViewUntil = System.currentTimeMillis() + PROVIDER_IN_WEBVIEW_MS;
        getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(address));
    }

    private void openTab(Uri url) {
        new CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(getActivity(), url);
    }

    /** Api 3: whether the app may show notifications: granted, denied or prompt. */
    @PluginMethod
    public void notificationPermission(PluginCall call) {
        call.resolve(permission());
    }

    /** Api 3: Android's notification permission dialog (Android 13 and up), then the answer. */
    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState(NOTIFICATIONS) == PermissionState.GRANTED) {
            call.resolve(permission());
            return;
        }
        requestPermissionForAlias(NOTIFICATIONS, call, "notificationAnswered");
    }

    @PermissionCallback
    private void notificationAnswered(PluginCall call) {
        call.resolve(permission());
    }

    private JSObject permission() {
        JSObject answer = new JSObject();
        boolean enabled = androidx.core.app.NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        String state = enabled ? "granted"
            : Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getPermissionState(NOTIFICATIONS) != PermissionState.DENIED ? "prompt"
            : "denied";
        answer.put("display", state);
        return answer;
    }

    /**
     * Api 3: replace the reminders set ahead ({key, title, body, at, url, constant, repeats}); see
     * Reminders. Api 10: with {@code keep}, add and change them only, taking nothing off.
     */
    @PluginMethod
    public void scheduleReminders(PluginCall call) {
        try {
            boolean keep = Boolean.TRUE.equals(call.getBoolean("keep", false));
            Reminders.handOver(getContext(), Reminders.parse(call.getArray("reminders", new com.getcapacitor.JSArray())), false, keep);
            call.resolve();
        } catch (JSONException error) {
            call.reject("bad reminders: " + error.getMessage(), "invalid");
        }
    }

    /**
     * Api 3: show one notification now ({tag, title, body, url}). Api 4: with {news: true, actions},
     * it is news from the server (an assignment, a share, a comment) that arrived while the app was
     * on screen, shown as the background check-in shows it, with its own buttons; the same tag as
     * the check-in's replaces rather than repeats.
     */
    @PluginMethod
    public void showNotification(PluginCall call) {
        String tag = call.getString("tag", "");
        if (Boolean.TRUE.equals(call.getBoolean("news", false))) {
            try {
                Reminders.showNews(getContext(), tag, call.getString("category", ""), call.getString("title", "PeckList"),
                    call.getString("body", ""), call.getString("url", "/today"), call.getArray("actions", new com.getcapacitor.JSArray()));
                call.resolve();
            } catch (JSONException error) {
                call.reject("bad news: " + error.getMessage(), "invalid");
            }
            return;
        }
        Reminders.show(getContext(), new Reminders.Reminder("now:" + tag, call.getString("title", ""), call.getString("body", ""),
            System.currentTimeMillis(), call.getString("url", "/"), false, true));
        call.resolve();
    }

    /** A notification tapped while the app was closed: its intent started the app. */
    @Override
    public void load() {
        super.load();
        // Before the page loads: where its start-up mark goes, the launch screen's place (LaunchPlace).
        LaunchPlace.tellPage(getActivity(), bridge.getWebView(), bridge.getLocalUrl(), ServerChoice.get(getContext()));
        if (getActivity() != null) opened(getActivity().getIntent());
        Held.listen(() -> notifyListeners("held", new JSObject(), true));
        // A picture the keyboard inserted (KeyboardContent), for the web app to paste where it went.
        // Offered only while the web app listens (an older one never does). No name: the web app
        // names it as a pasted picture.
        KeyboardContent.listen(new KeyboardContent.Listener() {
            @Override
            public boolean listening() {
                return hasListeners("keyboardFile");
            }

            @Override
            public void received(String mime, byte[] bytes) {
                JSObject file = new JSObject();
                file.put("name", "");
                file.put("mime", mime);
                file.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
                notifyListeners("keyboardFile", file);
            }
        });
    }

    /**
     * Api 7: Complete and Snooze pressed on reminders that the web app finishes (standalone, or a
     * server too old to move a repeating task), as {presses: [{action, taskId, minutes, at}]}, and
     * none of them left. A "held" event says more are waiting.
     */
    @PluginMethod
    public void held(PluginCall call) {
        JSObject result = new JSObject();
        result.put("presses", Held.take(getContext()));
        call.resolve(result);
    }

    /**
     * A notification tapped, or one of its buttons that finishes in the app: tell the web app where
     * to go and what to do (retained, so a web app still starting gets it too).
     */
    private boolean opened(Intent intent) {
        String url = intent == null ? null : intent.getStringExtra(Reminders.EXTRA_URL);
        if (url == null || !url.startsWith("/")) return false;
        if (!NotificationToken.carried(getContext(), intent)) {
            // Not from this app (MainActivity is exported): the app opens as it would anyway, and
            // nothing the intent asks for is done. A notification shown before this update has no
            // token either, so it just opens the app, once.
            Logger.info("PeckList", "Ignored a page to open that did not come from this app's notifications");
            forget(intent);
            return true;
        }
        if (!firstPress(intent, url)) {
            intent.removeExtra(Reminders.EXTRA_URL);
            return true;
        }
        Reminders.cancelShown(getContext(), intent.getIntExtra(Reminders.EXTRA_SHOWN, 0));
        JSObject event = new JSObject();
        event.put("url", url);
        String action = intent.getStringExtra(Reminders.EXTRA_ACTION);
        if (action != null) {
            event.put("action", action);
            event.put("taskId", intent.getStringExtra(Reminders.EXTRA_TASK));
            // Minutes are for a reminder's buttons, not a like or a dibs.
            if (Reminders.COMPLETE.equals(action) || Reminders.SNOOZE.equals(action)) {
                event.put("minutes", intent.getIntExtra(Reminders.EXTRA_MINUTES, Reminders.SNOOZE_MINUTES));
            }
        }
        // Handled: the same intent must not act again when the activity is recreated.
        intent.removeExtra(Reminders.EXTRA_URL);
        intent.removeExtra(NotificationToken.EXTRA);
        notifyListeners("notificationOpen", event, true);
        return true;
    }

    /** Drops what a notification's intent asks for, so none of it is acted on later. */
    private static void forget(Intent intent) {
        for (String extra : new String[] { Reminders.EXTRA_URL, Reminders.EXTRA_ACTION, Reminders.EXTRA_TASK,
            Reminders.EXTRA_MINUTES, Reminders.EXTRA_SHOWN, Reminders.EXTRA_PRESS, NotificationToken.EXTRA }) {
            intent.removeExtra(extra);
        }
    }

    /**
     * False for a press handled before, which Android hands back when the app returns from Recents
     * after its process died.
     */
    private boolean firstPress(Intent intent, String url) {
        String press = intent.getStringExtra(Reminders.EXTRA_PRESS);
        if (press == null) press = Presses.idFrom(intent.getAction(), intent.getDataString(), url);
        return Presses.first(getContext(), press);
    }

    /** A provider sign-in coming back: trade the code for a session in the WebView. A link: show how it went. */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (opened(intent)) return;
        Uri data = intent.getData();
        if (Gate.isReturn(getContext(), data)) {
            String home = ServerChoice.get(getContext());
            network.execute(() -> {
                try {
                    Gate.finish(getContext(), data);
                } catch (Exception error) {
                    Logger.warn("PeckList: the gate's pass did not open: " + error);
                }
                if (home != null) getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(home + "/"));
            });
            return;
        }
        String server = ServerChoice.get(getContext());
        if (server != null && NativeLink.isReturn(getContext(), data)) {
            String settings = NativeLink.settingsUrl(server, data);
            getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(settings));
            return;
        }
        if (!NativeSignIn.isReturn(getContext(), data)) return;
        NativeSignIn.Redeem redeem = NativeSignIn.finish(getContext(), ServerChoice.get(getContext()), data);
        if (redeem == null) {
            Logger.warn("PeckList: a sign-in came back that this app did not start");
            return;
        }
        getBridge().getWebView().post(() -> getBridge().getWebView().postUrl(redeem.url, redeem.body));
    }

    @Override
    protected void handleOnDestroy() {
        Held.listen(null);
        network.shutdownNow();
    }

    private void restart() {
        getActivity().runOnUiThread(() -> getActivity().recreate());
    }

    private String versionName() {
        try {
            PackageManager manager = getContext().getPackageManager();
            PackageInfo info = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? manager.getPackageInfo(getContext().getPackageName(), PackageManager.PackageInfoFlags.of(0))
                : manager.getPackageInfo(getContext().getPackageName(), 0);
            return info.versionName;
        } catch (PackageManager.NameNotFoundException error) {
            return "";
        }
    }
}
