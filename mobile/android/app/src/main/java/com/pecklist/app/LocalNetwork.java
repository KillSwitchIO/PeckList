package com.pecklist.app;

import android.content.Context;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import java.net.InetAddress;
import java.net.UnknownHostException;

/**
 * Android 17's local network permission. An app that targets API 37 reaches nothing on the local
 * network (a server at 192.168.1.20, nas.lan, a Tailscale address) until the person allows
 * ACCESS_LOCAL_NETWORK, and most PeckList servers are on one: without it the app could only say
 * "Could not reach that address". It is asked for when a server on the local network is entered
 * (ShellPlugin.checkServer), and at the start for a server chosen before the app targeted 37
 * (MainActivity). A server on the internet never brings the question up.
 */
final class LocalNetwork {

    /** Manifest.permission.ACCESS_LOCAL_NETWORK, by name: older Androids do not know it. */
    static final String PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK";

    /** Android 17: the first to hold an app that targets it to the permission. */
    static final int FIRST = 37;

    private LocalNetwork() {
    }

    /**
     * Whether Android counts this address as the local network: the private ranges, link-local,
     * carrier-grade NAT's range (100.64.0.0/10, also Tailscale's), IPv6 unique local addresses and
     * multicast. The phone itself (loopback) is not.
     */
    static boolean isLocal(InetAddress address) {
        if (address.isLoopbackAddress() || address.isAnyLocalAddress()) return false;
        if (address.isSiteLocalAddress() || address.isLinkLocalAddress() || address.isMulticastAddress()) return true;
        byte[] bytes = address.getAddress();
        if (bytes.length == 4) return (bytes[0] & 0xff) == 100 && (bytes[1] & 0xc0) == 64;
        return (bytes[0] & 0xfe) == 0xfc;
    }

    /** Whether this phone holds the app to the permission at all. */
    static boolean enforced(Context context) {
        return Build.VERSION.SDK_INT >= FIRST && context.getApplicationInfo().targetSdkVersion >= FIRST;
    }

    static boolean granted(Context context) {
        return context.checkSelfPermission(PERMISSION) == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * Whether the server is out of reach until the permission is given: it is on the local
     * network, by any address its name has, and the app may not go there yet. Looks the name up,
     * so never on the main thread; a name that cannot be found is left to the server check to
     * report.
     */
    static boolean blocked(Context context, String origin) {
        if (origin == null || !enforced(context) || granted(context)) return false;
        String host = Uri.parse(origin).getHost();
        if (host == null) return false;
        try {
            for (InetAddress address : InetAddress.getAllByName(host)) {
                if (isLocal(address)) return true;
            }
        } catch (UnknownHostException | SecurityException unknown) {
            return false;
        }
        return false;
    }
}
