package com.velumix.musecode.phone;

import org.junit.Test;
import static org.junit.Assert.*;

public class DesktopAddressTest {
    @Test public void usbAllowsOnlyTheExactLoopbackEndpoint() {
        DesktopAddress usb = DesktopAddress.parse(DesktopAddress.USB_ORIGIN + "/#pair=" + "d".repeat(64));
        assertTrue(usb.usb);
        assertTrue(usb.contains(DesktopAddress.USB_ORIGIN + "/api/sessions"));
        assertFalse(usb.contains("http://127.0.0.1:8080/api/me"));
        assertFalse(usb.contains("https://desktop.tail123.ts.net:8443/api/me"));
        for (String address : new String[] {"http://192.168.1.1:43827/", "http://localhost:43827/", "http://127.0.0.1:8080/", "http://attacker@127.0.0.1:43827/", "http://127.0.0.1.evil.com:43827/", "http://2130706433:43827/"}) {
            assertThrows(IllegalArgumentException.class, () -> DesktopAddress.parse(address));
        }
    }
    @Test public void lanAllowsOnlyPrivateRfc1918Ipv4OnPort43828() {
        DesktopAddress lan = DesktopAddress.parse("http://10.0.0.160:43828/#pair=" + "e".repeat(64));
        assertTrue(lan.lan);
        assertFalse(lan.usb);
        assertEquals("http://10.0.0.160:43828", lan.origin);
        assertTrue(lan.contains("http://10.0.0.160:43828/api/sessions"));
        assertFalse(lan.contains("http://10.0.0.160:43827/api/me"));
        assertFalse(lan.contains("http://10.0.0.161:43828/api/me"));
        assertTrue(DesktopAddress.parse("http://192.168.1.25:43828/").lan);
        assertTrue(DesktopAddress.parse("http://172.16.0.5:43828").lan);
        for (String bad : new String[] {
                "http://8.8.8.8:43828/", "http://100.105.100.54:43828/", "http://127.0.0.1:43828/",
                "http://172.15.0.1:43828/", "http://172.32.0.1:43828/", "http://10.0.0.01:43828/",
                "http://10.0.0.160:8080/", "https://10.0.0.160:43828/", "http://user@10.0.0.160:43828/"
        }) {
            assertThrows(bad, IllegalArgumentException.class, () -> DesktopAddress.parse(bad));
        }
    }
    @Test public void tunnelAllowsOnlyHttpsTrycloudflareOrigins() {
        DesktopAddress tunnel = DesktopAddress.parse("https://quiet-river-42.trycloudflare.com/#pair=" + "f".repeat(64));
        assertTrue(tunnel.tunnel);
        assertFalse(tunnel.usb);
        assertFalse(tunnel.lan);
        assertEquals("https://quiet-river-42.trycloudflare.com", tunnel.origin);
        assertTrue(tunnel.contains("https://quiet-river-42.trycloudflare.com/api/sessions"));
        assertTrue(tunnel.contains("https://quiet-river-42.trycloudflare.com:443/api/me"));
        assertFalse(tunnel.contains("http://quiet-river-42.trycloudflare.com/api/me"));
        assertFalse(tunnel.contains("https://other-river.trycloudflare.com/api/me"));
        for (String bad : new String[] {
                "http://quiet-river.trycloudflare.com/",
                "https://sub.quiet-river.trycloudflare.com/",
                "https://quiet-river.trycloudflare.com:8443/",
                "https://trycloudflare.com/",
                "https://user@quiet-river.trycloudflare.com/"
        }) {
            assertThrows(bad, IllegalArgumentException.class, () -> DesktopAddress.parse(bad));
        }
    }
    private static final String ORIGIN = "https://desktop.tail123.ts.net:8443";
    @Test public void acceptsDesktopQrButNeverStoresItsSecretInOrigin() {
        String qr = ORIGIN + "/#pair=" + "a".repeat(64);
        DesktopAddress address = DesktopAddress.parse(qr);
        assertEquals(ORIGIN, address.origin);
        assertEquals(qr, address.url);
        assertEquals(ORIGIN + "/", DesktopAddress.parse("  " + ORIGIN + "  ").url);
    }
    @Test public void rejectsUntrustedAddressesAndAmbiguousUrls() {
        String[] invalid = { "http://desktop.tail123.ts.net:8443/", "https://example.com:8443/",
                "https://desktop.tail123.ts.net.evil.com:8443/", "https://desktop.tail123.ts.net@evil.com:8443/",
                "https://evil.com@desktop.tail123.ts.net:8443/", "https://desktop.tail123.ts.net/",
                "https://desktop.tail123.ts.net:443/", "https://100.100.100.100:8443/",
                ORIGIN + "/api/logout", ORIGIN + "/%2e%2e/", ORIGIN + "/?pair=secret",
                ORIGIN + "/#pair=too-short", ORIGIN + "/#pair=" + "a".repeat(64) + "&redirect=evil",
                "javascript:alert(1)", "file:///data/data/credentials", "intent://example.com", "https://x.ts.net:8443/",
                "https://desktop.tail123.ts.net.:8443/", "https://desktop.tail123.ts.net:8443\\@evil.com/", "" };
        for (String input : invalid) assertThrows(input, IllegalArgumentException.class, () -> DesktopAddress.parse(input));
    }
    @Test public void onlyLoadsResourcesFromTheSelectedDesktop() {
        DesktopAddress desktop = DesktopAddress.parse(ORIGIN);
        assertTrue(desktop.contains(ORIGIN + "/api/sessions?after=1"));
        assertTrue(desktop.contains(ORIGIN + "/assets/app.js"));
        assertFalse(desktop.contains("https://other.tail123.ts.net:8443/"));
        assertFalse(desktop.contains(ORIGIN + ".evil.com/"));
        assertFalse(desktop.contains("https://attacker@desktop.tail123.ts.net:8443/"));
        assertFalse(desktop.contains("http://desktop.tail123.ts.net:8443/"));
        assertFalse(desktop.contains(null));
    }
    @Test public void rescanningForcesANewDocumentAndPreservesTheInvitation() {
        DesktopAddress desktop = DesktopAddress.parse(ORIGIN + "/#pair=" + "c".repeat(64));
        String first = desktop.navigationUrl();
        String second = desktop.navigationUrl();
        assertNotEquals(first.split("#")[0], second.split("#")[0]);
        assertTrue(desktop.contains(first));
        assertTrue(first.endsWith("#pair=" + "c".repeat(64)));
        assertEquals(ORIGIN + "/", DesktopAddress.parse(ORIGIN).navigationUrl());
    }
}
