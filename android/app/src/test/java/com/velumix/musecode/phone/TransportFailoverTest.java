package com.velumix.musecode.phone;

import android.content.Context;
import android.content.SharedPreferences;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class TransportFailoverTest {

    private static SharedPreferences freshPrefs() {
        SharedPreferences prefs = RuntimeEnvironment.getApplication()
                .getSharedPreferences("failover-test-" + System.nanoTime(), Context.MODE_PRIVATE);
        prefs.edit().clear().commit();
        return prefs;
    }

    private static TransportFailover.Probe probeOf(Set<String> tcpReachable, Set<String> authReady) {
        return new TransportFailover.Probe() {
            @Override public boolean isTcpReachable(DesktopAddress address) {
                return tcpReachable.contains(address.origin);
            }
            @Override public boolean isAuthenticatedReady(DesktopAddress address) {
                return authReady.contains(address.origin);
            }
        };
    }

    @Test public void ordersSavedEndpointsByPriorityUsbLanTailscaleTunnel() {
        SharedPreferences prefs = freshPrefs();
        DesktopAddress tunnel = DesktopAddress.parse("https://calm-lake-9.trycloudflare.com/#pair=" + "a".repeat(64));
        DesktopAddress ts = DesktopAddress.parse("https://desk.tail123.ts.net:8443/");
        DesktopAddress lan = DesktopAddress.parse("http://10.0.0.160:43828/");
        DesktopAddress usb = DesktopAddress.parse(DesktopAddress.USB_ORIGIN);

        TransportFailover.remember(prefs, tunnel);
        TransportFailover.remember(prefs, ts);
        TransportFailover.remember(prefs, lan);
        TransportFailover.remember(prefs, usb);

        // Pairing secrets must never be persisted in any transport slot.
        assertFalse(prefs.getAll().toString().contains("pair="));

        List<DesktopAddress> ordered = TransportFailover.savedEndpoints(prefs, tunnel);
        assertEquals(4, ordered.size());
        assertEquals(DesktopAddress.Transport.USB, ordered.get(0).transport());
        assertEquals(DesktopAddress.Transport.LAN, ordered.get(1).transport());
        assertEquals(DesktopAddress.Transport.TAILSCALE, ordered.get(2).transport());
        assertEquals(DesktopAddress.Transport.TUNNEL, ordered.get(3).transport());
    }

    @Test public void offlineFailoverPrefersCurrentWhenReachableOtherwiseHighestPriorityAuthenticated() {
        SharedPreferences prefs = freshPrefs();
        DesktopAddress lan = DesktopAddress.parse("http://10.0.0.160:43828/");
        DesktopAddress ts = DesktopAddress.parse("https://desk.tail123.ts.net:8443/");
        DesktopAddress tunnel = DesktopAddress.parse("https://calm-lake-9.trycloudflare.com/");
        TransportFailover.remember(prefs, tunnel);
        TransportFailover.remember(prefs, ts);
        TransportFailover.remember(prefs, lan);

        // Current LAN still reachable -> stay on LAN.
        DesktopAddress stayed = TransportFailover.findBestForOffline(
                prefs, lan, true, probeOf(Collections.singleton(lan.origin), Collections.singleton(ts.origin)));
        assertNotNull(stayed);
        assertEquals(lan.origin, stayed.origin);

        // LAN unreachable (walked onto 5G), both Tailscale & Tunnel authenticated -> picks Tailscale over Tunnel.
        DesktopAddress switched = TransportFailover.findBestForOffline(
                prefs, lan, true, probeOf(
                        Collections.emptySet(),
                        new HashSet<>(Arrays.asList(ts.origin, tunnel.origin))));
        assertNotNull(switched);
        assertEquals(ts.origin, switched.origin);

        // Failover disabled -> returns null instead of switching.
        assertNull(TransportFailover.findBestForOffline(
                prefs, lan, false, probeOf(Collections.emptySet(), Collections.singleton(ts.origin))));
    }

    @Test public void skipsUnauthenticatedAlternateEndpointsDuringFailover() {
        SharedPreferences prefs = freshPrefs();
        DesktopAddress lan = DesktopAddress.parse("http://10.0.0.160:43828/");
        DesktopAddress ts = DesktopAddress.parse("https://desk.tail123.ts.net:8443/");
        DesktopAddress tunnel = DesktopAddress.parse("https://calm-lake-9.trycloudflare.com/");
        TransportFailover.remember(prefs, ts);
        TransportFailover.remember(prefs, tunnel);
        TransportFailover.remember(prefs, lan);

        // Tailscale is TCP-reachable only (not authenticated), Tunnel IS authenticated -> selects Tunnel.
        DesktopAddress chosen = TransportFailover.findBestForOffline(
                prefs, lan, true, probeOf(
                        Collections.singleton(ts.origin),
                        Collections.singleton(tunnel.origin)));
        assertNotNull(chosen);
        assertEquals(tunnel.origin, chosen.origin);
    }

    @Test public void networkChangeStaysPutWhileActiveEndpointIsHealthyAndSwitchesWhenDead() {
        SharedPreferences prefs = freshPrefs();
        DesktopAddress lan = DesktopAddress.parse("http://10.0.0.160:43828/");
        DesktopAddress ts = DesktopAddress.parse("https://desk.tail123.ts.net:8443/");
        TransportFailover.remember(prefs, ts);
        TransportFailover.remember(prefs, lan);

        // Active LAN healthy -> null (no interruption).
        assertNull(TransportFailover.findFailoverOnNetworkChange(
                prefs, lan, true, probeOf(Collections.singleton(lan.origin), new HashSet<>(Arrays.asList(lan.origin, ts.origin)))));

        // Active LAN lost on Wi-Fi -> 5G transition -> switches to Tailscale.
        DesktopAddress next = TransportFailover.findFailoverOnNetworkChange(
                prefs, lan, true, probeOf(Collections.singleton(ts.origin), Collections.singleton(ts.origin)));
        assertNotNull(next);
        assertEquals(ts.origin, next.origin);
    }

    @Test public void rejectsTamperedOrMismatchedTransportPrefs() {
        SharedPreferences prefs = freshPrefs();
        prefs.edit()
                .putString(TransportFailover.keyFor(DesktopAddress.Transport.LAN), "https://evil.example.com/")
                .putString(TransportFailover.keyFor(DesktopAddress.Transport.USB), "http://10.0.0.5:43828")
                .putString(TransportFailover.keyFor(DesktopAddress.Transport.TAILSCALE), "https://desk.tail123.ts.net:8443")
                .commit();

        List<DesktopAddress> list = TransportFailover.savedEndpoints(prefs, null);
        assertEquals(1, list.size());
        assertEquals("https://desk.tail123.ts.net:8443", list.get(0).origin);
    }

    @Test public void backgroundFailoverRespectsToggleAndExcludesCurrent() {
        SharedPreferences prefs = freshPrefs();
        DesktopAddress usb = DesktopAddress.parse(DesktopAddress.USB_ORIGIN);
        DesktopAddress ts = DesktopAddress.parse("https://desk.tail123.ts.net:8443/");
        TransportFailover.remember(prefs, ts);
        TransportFailover.remember(prefs, usb);

        DesktopAddress found = TransportFailover.findBackgroundFailover(
                prefs, usb, probeOf(Collections.singleton(ts.origin), Collections.singleton(ts.origin)));
        assertNotNull(found);
        assertEquals(ts.origin, found.origin);

        TransportFailover.setEnabled(prefs, false);
        assertNull(TransportFailover.findBackgroundFailover(
                prefs, usb, probeOf(Collections.singleton(ts.origin), Collections.singleton(ts.origin))));
    }
}
