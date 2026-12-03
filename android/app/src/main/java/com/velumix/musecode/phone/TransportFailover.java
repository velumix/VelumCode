package com.velumix.musecode.phone;

import android.content.SharedPreferences;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Remembers paired desktop endpoints per transport and selects the highest-priority
 * reachable route (USB -> Local Wi-Fi LAN -> Tailscale -> Anywhere) on disconnect
 * or network transitions (e.g. Wi-Fi <-> 5G or USB unplug).
 */
final class TransportFailover {
    static final String PREF_FAILOVER_ENABLED = "auto_failover_enabled";
    private static final String KEY_USB = "origin_usb";
    private static final String KEY_LAN = "origin_lan";
    private static final String KEY_TAILSCALE = "origin_tailscale";
    private static final String KEY_TUNNEL = "origin_tunnel";

    private static final DesktopAddress.Transport[] PRIORITY = {
            DesktopAddress.Transport.USB,
            DesktopAddress.Transport.LAN,
            DesktopAddress.Transport.TAILSCALE,
            DesktopAddress.Transport.TUNNEL
    };

    interface Probe {
        /** Returns true if the address responds at TCP level (for reconnecting the active origin). */
        boolean isTcpReachable(DesktopAddress address);

        /** Returns true if the address is reachable and already authenticated (/api/me == 200). */
        boolean isAuthenticatedReady(DesktopAddress address);
    }

    static final Probe LIVE_PROBE = new Probe() {
        @Override public boolean isTcpReachable(DesktopAddress address) {
            String host = address.usb ? "127.0.0.1" : address.hostname;
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress(host, address.port()), address.probeTimeoutMs());
                return true;
            } catch (IOException e) {
                return false;
            }
        }

        @Override public boolean isAuthenticatedReady(DesktopAddress address) {
            String cookie = BotNotificationService.readCookie(address);
            if (cookie == null || cookie.isEmpty()) return false;
            if (!isTcpReachable(address)) return false;
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(address.origin + "/api/me").openConnection();
                conn.setRequestMethod("GET");
                conn.setInstanceFollowRedirects(false);
                int timeout = address.probeTimeoutMs();
                conn.setConnectTimeout(timeout);
                conn.setReadTimeout(timeout);
                conn.setRequestProperty("Cookie", cookie);
                conn.setRequestProperty("User-Agent", "VelumCodeAndroid/" + BuildConfig.VERSION_NAME);
                return conn.getResponseCode() == HttpURLConnection.HTTP_OK;
            } catch (IOException e) {
                return false;
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
    };

    private TransportFailover() {}

    static boolean isEnabled(SharedPreferences prefs) {
        return prefs == null || prefs.getBoolean(PREF_FAILOVER_ENABLED, true);
    }

    static void setEnabled(SharedPreferences prefs, boolean enabled) {
        if (prefs == null) return;
        prefs.edit().putBoolean(PREF_FAILOVER_ENABLED, enabled).apply();
    }

    /** Saves the origin into its transport slot while keeping the active "origin" updated. */
    static void remember(SharedPreferences prefs, DesktopAddress address) {
        if (prefs == null || address == null) return;
        prefs.edit()
                .putString("origin", address.origin)
                .putString(keyFor(address.transport()), address.origin)
                .apply();
    }

    static void forgetTransport(SharedPreferences prefs, DesktopAddress.Transport transport) {
        if (prefs == null || transport == null) return;
        prefs.edit().remove(keyFor(transport)).apply();
    }

    /** Returns all valid saved endpoints ordered by priority: USB -> LAN -> Tailscale -> Tunnel. */
    static List<DesktopAddress> savedEndpoints(SharedPreferences prefs, DesktopAddress current) {
        List<DesktopAddress> list = new ArrayList<>(PRIORITY.length);
        for (DesktopAddress.Transport transport : PRIORITY) {
            DesktopAddress candidate = null;
            if (current != null && current.transport() == transport) {
                candidate = current;
            } else if (prefs != null) {
                candidate = parseOrNull(prefs.getString(keyFor(transport), null));
                if (candidate != null && candidate.transport() != transport) {
                    candidate = null;
                }
            }
            if (candidate != null) {
                list.add(candidate);
            }
        }
        return Collections.unmodifiableList(list);
    }

    /**
     * Picks the best reachable endpoint when the current connection is offline.
     * Prefers keeping the current origin if it is reachable; otherwise fails over in priority
     * order (USB -> LAN -> Tailscale -> Tunnel) to the first alternate endpoint that is both
     * reachable and already authenticated.
     */
    static DesktopAddress findBestForOffline(
            SharedPreferences prefs,
            DesktopAddress current,
            boolean allowFailover,
            Probe probe) {
        if (current != null && probe.isTcpReachable(current)) {
            return current;
        }
        if (!allowFailover) {
            return null;
        }
        for (DesktopAddress candidate : savedEndpoints(prefs, current)) {
            if (current != null && candidate.origin.equals(current.origin)) continue;
            if (probe.isAuthenticatedReady(candidate)) {
                return candidate;
            }
        }
        return null;
    }

    /**
     * Checks health after a network change while already connected.
     * If the active endpoint is still healthy, returns null (stay put, no interruption).
     * Otherwise returns the highest-priority authenticated alternate endpoint, or null if none.
     */
    static DesktopAddress findFailoverOnNetworkChange(
            SharedPreferences prefs,
            DesktopAddress current,
            boolean allowFailover,
            Probe probe) {
        if (current == null || !allowFailover) return null;
        if (probe.isAuthenticatedReady(current) || probe.isTcpReachable(current)) {
            return null;
        }
        for (DesktopAddress candidate : savedEndpoints(prefs, current)) {
            if (candidate.origin.equals(current.origin)) continue;
            if (probe.isAuthenticatedReady(candidate)) {
                return candidate;
            }
        }
        return null;
    }

    /**
     * Picks an alternate authenticated endpoint for background services (e.g. BotNotificationService)
     * when the current endpoint fails to connect.
     */
    static DesktopAddress findBackgroundFailover(
            SharedPreferences prefs,
            DesktopAddress current,
            Probe probe) {
        if (!isEnabled(prefs)) return null;
        for (DesktopAddress candidate : savedEndpoints(prefs, current)) {
            if (current != null && candidate.origin.equals(current.origin)) continue;
            if (probe.isAuthenticatedReady(candidate)) {
                return candidate;
            }
        }
        return null;
    }

    static String keyFor(DesktopAddress.Transport transport) {
        switch (transport) {
            case USB: return KEY_USB;
            case LAN: return KEY_LAN;
            case TUNNEL: return KEY_TUNNEL;
            case TAILSCALE:
            default: return KEY_TAILSCALE;
        }
    }

    private static DesktopAddress parseOrNull(String raw) {
        if (raw == null || raw.isEmpty()) return null;
        try {
            return DesktopAddress.parse(raw);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
