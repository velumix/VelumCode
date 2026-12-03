package com.velumix.musecode.phone;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Checks GitHub Releases for newer signed Velum Code Android APKs, downloads them over HTTPS
 * strictly from GitHub hosts, verifies SHA-256, and hands the APK to Android's package installer.
 */
final class AppUpdater {
    static final String REPO = "velumix/VelumCode";
    static final String FEED_URL = "https://github.com/" + REPO + "/releases/latest/download/android-latest.json";
    private static final String RELEASE_DOWNLOAD_PREFIX = "https://github.com/" + REPO + "/releases/download/";
    private static final Set<String> ALLOWED_HOSTS = new HashSet<>(Arrays.asList(
            "github.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com"
    ));
    private static final Pattern SHA256_HEX = Pattern.compile("[0-9a-f]{64}");
    private static final Pattern VERSION_NAME = Pattern.compile("[0-9]+\\.[0-9]+\\.[0-9]+(?:-[A-Za-z0-9.]+)?");
    private static final int MAX_MANIFEST_BYTES = 64 * 1024;
    private static final long MAX_APK_BYTES = 50L * 1024 * 1024;
    private static final int MAX_REDIRECTS = 5;

    static final class ReleaseInfo {
        final int versionCode;
        final String versionName;
        final String url;
        final String sha256;
        final String notes;

        ReleaseInfo(int versionCode, String versionName, String url, String sha256, String notes) {
            this.versionCode = versionCode;
            this.versionName = versionName;
            this.url = url;
            this.sha256 = sha256;
            this.notes = notes;
        }
    }

    interface ProgressListener {
        void onProgress(int percent);
    }

    private AppUpdater() {}

    static boolean isAllowedDownloadUrl(String value) {
        if (value == null || !value.startsWith(RELEASE_DOWNLOAD_PREFIX) || !value.endsWith(".apk")) {
            return false;
        }
        return isAllowedRedirectUrl(value);
    }

    static boolean isAllowedRedirectUrl(String value) {
        if (value == null || value.length() > 2048) return false;
        try {
            URI uri = new URI(value);
            if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
            String host = uri.getHost();
            if (host == null) return false;
            int port = uri.getPort();
            if (port != -1 && port != 443) return false;
            return uri.getRawUserInfo() == null
                    && ALLOWED_HOSTS.contains(host.toLowerCase(Locale.ROOT));
        } catch (URISyntaxException e) {
            return false;
        }
    }

    static ReleaseInfo parseManifest(String body, int currentVersionCode) throws IOException {
        try {
            JSONObject obj = new JSONObject(body);
            int versionCode = obj.getInt("versionCode");
            String versionName = obj.getString("versionName").trim();
            String url = obj.getString("url").trim();
            String sha256 = obj.getString("sha256").trim().toLowerCase(Locale.ROOT);
            String notes = obj.optString("notes", "").trim();
            if (versionCode <= 0 || !VERSION_NAME.matcher(versionName).matches()) {
                throw new IOException("Invalid release version in GitHub manifest.");
            }
            if (!isAllowedDownloadUrl(url)) {
                throw new IOException("Release APK URL is not a trusted GitHub release asset.");
            }
            if (!SHA256_HEX.matcher(sha256).matches()) {
                throw new IOException("Release manifest is missing a valid SHA-256 checksum.");
            }
            if (versionCode <= currentVersionCode) {
                return null;
            }
            if (notes.length() > 500) {
                notes = notes.substring(0, 500) + "…";
            }
            return new ReleaseInfo(versionCode, versionName, url, sha256, notes);
        } catch (JSONException e) {
            throw new IOException("Could not read GitHub release manifest.", e);
        }
    }

    static ReleaseInfo checkForUpdate(int currentVersionCode) throws IOException {
        HttpURLConnection conn = openTrustedHttps(FEED_URL);
        try {
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_NOT_FOUND) {
                return null;
            }
            if (code != HttpURLConnection.HTTP_OK) {
                throw new IOException("GitHub returned HTTP " + code + ".");
            }
            String body = readBoundedString(conn.getInputStream(), MAX_MANIFEST_BYTES);
            return parseManifest(body, currentVersionCode);
        } finally {
            conn.disconnect();
        }
    }

    static File downloadAndVerify(Context context, ReleaseInfo release, ProgressListener listener) throws IOException {
        if (!isAllowedDownloadUrl(release.url)) {
            throw new IOException("Refused untrusted download URL.");
        }
        File dir = new File(context.getCacheDir(), "updates");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Could not create update cache folder.");
        }
        File temp = new File(dir, "velumcode-update.apk.tmp");
        File dest = new File(dir, "velumcode-update.apk");
        deleteQuietly(temp);
        deleteQuietly(dest);

        HttpURLConnection conn = openTrustedHttps(release.url);
        try {
            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                throw new IOException("Download failed with HTTP " + code + ".");
            }
            long total = conn.getContentLengthLong();
            if (total > MAX_APK_BYTES) {
                throw new IOException("APK exceeds maximum allowed size.");
            }
            MessageDigest sha = sha256Digest();
            long written = 0;
            int lastPercent = -1;
            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 FileOutputStream out = new FileOutputStream(temp)) {
                byte[] buffer = new byte[16 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    written += read;
                    if (written > MAX_APK_BYTES) {
                        throw new IOException("APK exceeds maximum allowed size.");
                    }
                    sha.update(buffer, 0, read);
                    out.write(buffer, 0, read);
                    if (listener != null && total > 0) {
                        int percent = (int) Math.min(100, (written * 100L) / total);
                        if (percent != lastPercent) {
                            lastPercent = percent;
                            listener.onProgress(percent);
                        }
                    }
                }
            }
            String actual = toHex(sha.digest());
            if (!actual.equals(release.sha256)) {
                deleteQuietly(temp);
                throw new IOException("Downloaded APK checksum did not match GitHub release.");
            }
            if (!temp.renameTo(dest)) {
                deleteQuietly(temp);
                throw new IOException("Could not stage verified APK.");
            }
            return dest;
        } catch (IOException e) {
            deleteQuietly(temp);
            deleteQuietly(dest);
            throw e;
        } finally {
            conn.disconnect();
        }
    }

    static boolean canInstallPackages(Context context) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                || context.getPackageManager().canRequestPackageInstalls();
    }

    static Intent unknownSourcesIntent(Context context) {
        return new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName()));
    }

    static Intent installApkIntent(Context context, File apkFile) {
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".updater", apkFile);
        return new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    static void cleanupCache(Context context) {
        File dir = new File(context.getCacheDir(), "updates");
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) {
            deleteQuietly(file);
        }
    }

    static String sha256Hex(byte[] data) {
        return toHex(sha256Digest().digest(data));
    }

    private static HttpURLConnection openTrustedHttps(String initialUrl) throws IOException {
        String current = initialUrl;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!isAllowedRedirectUrl(current)) {
                throw new IOException("Blocked redirect to untrusted host.");
            }
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15_000);
            conn.setReadTimeout(30_000);
            conn.setRequestProperty("User-Agent", "VelumCodeAndroid/" + BuildConfig.VERSION_NAME);
            conn.setRequestProperty("Accept", "application/json, application/octet-stream");
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IOException("Redirect response missing Location header.");
                }
                current = new URL(new URL(current), location).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("Too many redirects from GitHub.");
    }

    private static String readBoundedString(InputStream input, int maxBytes) throws IOException {
        try (InputStream in = new BufferedInputStream(input)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int read;
            while ((read = in.read(buf)) != -1) {
                if (out.size() + read > maxBytes) {
                    throw new IOException("Release manifest is unexpectedly large.");
                }
                out.write(buf, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static MessageDigest sha256Digest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(Character.forDigit((b >>> 4) & 0xf, 16));
            sb.append(Character.forDigit(b & 0xf, 16));
        }
        return sb.toString();
    }

    private static void deleteQuietly(File file) {
        if (file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }
}
