package com.velumix.musecode.phone;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;

/** Only private Tailscale HTTPS, built-in Anywhere HTTPS tunnel, private RFC1918 LAN port 43828, or USB loopback port 43827. */
final class DesktopAddress {
    enum Transport {
        USB,
        LAN,
        TAILSCALE,
        TUNNEL
    }

    static final String USB_ORIGIN = "http://127.0.0.1:43827";
    static final int USB_PORT = 43827;
    static final int LAN_PORT = 43828;
    private static final Pattern HOST = Pattern.compile("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.ts\\.net");
    private static final Pattern TUNNEL_HOST = Pattern.compile("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.trycloudflare\\.com");
    final String origin;
    final String url;
    final String hostname;
    final boolean usb;
    final boolean lan;
    final boolean tunnel;

    private DesktopAddress(URI uri, boolean usb, boolean lan, boolean tunnel) {
        hostname = uri.getHost().toLowerCase(Locale.ROOT);
        this.usb = usb;
        this.lan = lan;
        this.tunnel = tunnel;
        origin = usb ? USB_ORIGIN : lan ? "http://" + hostname + ":" + LAN_PORT : tunnel ? "https://" + hostname : "https://" + hostname + ":8443";
        url = origin + "/" + (uri.getRawFragment() == null ? "" : "#" + uri.getRawFragment());
    }

    static boolean isPrivateLanIpv4(String host) {
        if (host == null) return false;
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return false;
        int[] octets = new int[4];
        for (int i = 0; i < 4; i++) {
            String part = parts[i];
            if (part.isEmpty() || part.length() > 3) return false;
            if (part.length() > 1 && part.charAt(0) == '0') return false;
            int value = 0;
            for (int j = 0; j < part.length(); j++) {
                char c = part.charAt(j);
                if (c < '0' || c > '9') return false;
                value = value * 10 + (c - '0');
            }
            if (value > 255) return false;
            octets[i] = value;
        }
        return octets[0] == 10
                || (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31)
                || (octets[0] == 192 && octets[1] == 168);
    }

    static DesktopAddress parse(String input) {
        if (input == null || input.length() > 1024) throw new IllegalArgumentException("Invalid desktop link");
        try {
            URI uri = new URI(input.trim());
            String host = uri.getHost();
            boolean tailnet = "https".equalsIgnoreCase(uri.getScheme()) && host != null
                    && HOST.matcher(host.toLowerCase(Locale.ROOT)).matches() && uri.getPort() == 8443;
            boolean tunnelHost = "https".equalsIgnoreCase(uri.getScheme()) && host != null
                    && TUNNEL_HOST.matcher(host.toLowerCase(Locale.ROOT)).matches()
                    && (uri.getPort() == -1 || uri.getPort() == 443);
            boolean cable = "http".equalsIgnoreCase(uri.getScheme()) && "127.0.0.1".equals(host) && uri.getPort() == USB_PORT;
            boolean localLan = "http".equalsIgnoreCase(uri.getScheme()) && isPrivateLanIpv4(host) && uri.getPort() == LAN_PORT;
            if ((!tailnet && !tunnelHost && !cable && !localLan) || uri.getRawUserInfo() != null || uri.getRawQuery() != null
                    || !(uri.getRawPath().isEmpty() || "/".equals(uri.getRawPath()))
                    || (uri.getRawFragment() != null && !uri.getRawFragment().matches("pair=[a-f0-9]{64}"))) {
                throw new IllegalArgumentException("Invalid desktop link");
            }
            return new DesktopAddress(uri, cable, localLan, tunnelHost);
        } catch (URISyntaxException e) {
            throw new IllegalArgumentException("Invalid desktop link");
        }
    }

    boolean contains(String value) {
        try {
            URI uri = new URI(value);
            String expectedScheme = (usb || lan) ? "http" : "https";
            int port = uri.getPort();
            boolean portMatches = tunnel
                    ? (port == -1 || port == 443)
                    : port == (usb ? USB_PORT : lan ? LAN_PORT : 8443);
            return expectedScheme.equalsIgnoreCase(uri.getScheme()) && hostname.equalsIgnoreCase(uri.getHost())
                    && portMatches && uri.getRawUserInfo() == null;
        } catch (URISyntaxException | NullPointerException e) { return false; }
    }

    String navigationUrl() {
        int fragment = url.indexOf('#');
        // A new fragment alone is a same-document navigation. The phone UI reads
        // invitations on mount, so each scan must create a fresh document.
        return fragment < 0 ? url : origin + "/?connect=" + UUID.randomUUID() + url.substring(fragment);
    }

    Transport transport() {
        if (usb) return Transport.USB;
        if (lan) return Transport.LAN;
        if (tunnel) return Transport.TUNNEL;
        return Transport.TAILSCALE;
    }

    int port() {
        if (usb) return USB_PORT;
        if (lan) return LAN_PORT;
        if (tunnel) return 443;
        return 8443;
    }

    int probeTimeoutMs() {
        if (usb) return 500;
        if (lan) return 800;
        if (tunnel) return 2500;
        return 2000;
    }
}
