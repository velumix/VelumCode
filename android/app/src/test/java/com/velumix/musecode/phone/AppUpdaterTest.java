package com.velumix.musecode.phone;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class AppUpdaterTest {
    private static final String VALID_SHA = "a".repeat(64);
    private static final String VALID_URL =
            "https://github.com/velumix/VelumCode/releases/download/v0.7.46/VelumCode-Android-0.7.46.apk";

    @Test
    public void parsesNewerGitHubReleaseAndIgnoresCurrentOrOlder() throws Exception {
        String json = "{\"versionCode\":16,\"versionName\":\"0.7.46\",\"url\":\"" + VALID_URL
                + "\",\"sha256\":\"" + VALID_SHA + "\",\"notes\":\"Wi-Fi pairing\"}";
        AppUpdater.ReleaseInfo newer = AppUpdater.parseManifest(json, 15);
        assertNotNull(newer);
        assertEquals(16, newer.versionCode);
        assertEquals("0.7.46", newer.versionName);
        assertEquals(VALID_URL, newer.url);
        assertEquals(VALID_SHA, newer.sha256);
        assertEquals("Wi-Fi pairing", newer.notes);

        assertNull(AppUpdater.parseManifest(json, 16));
        assertNull(AppUpdater.parseManifest(json, 17));
    }

    @Test
    public void rejectsUntrustedDownloadUrlsAndRedirectHosts() {
        assertTrue(AppUpdater.isAllowedDownloadUrl(VALID_URL));
        assertFalse(AppUpdater.isAllowedDownloadUrl("http://github.com/velumix/VelumCode/releases/download/v0.7.46/app.apk"));
        assertFalse(AppUpdater.isAllowedDownloadUrl("https://github.com/other/repo/releases/download/v1.0.0/app.apk"));
        assertFalse(AppUpdater.isAllowedDownloadUrl("https://evil.example/velumix/VelumCode/releases/download/v0.7.46/app.apk"));
        assertFalse(AppUpdater.isAllowedDownloadUrl("https://github.com/velumix/VelumCode/releases/download/v0.7.46/app.exe"));

        assertTrue(AppUpdater.isAllowedRedirectUrl("https://objects.githubusercontent.com/github-production-release-asset-123/file"));
        assertTrue(AppUpdater.isAllowedRedirectUrl("https://release-assets.githubusercontent.com/github-production-release-asset-123/file"));
        assertFalse(AppUpdater.isAllowedRedirectUrl("http://objects.githubusercontent.com/file"));
        assertFalse(AppUpdater.isAllowedRedirectUrl("https://objects.githubusercontent.com.attacker.com/file"));
        assertFalse(AppUpdater.isAllowedRedirectUrl("https://user@github.com/velumix/VelumCode/releases/download/v0.7.46/app.apk"));
    }

    @Test
    public void rejectsBadChecksumOrNonGitHubManifestUrl() {
        String badSha = "{\"versionCode\":16,\"versionName\":\"0.7.46\",\"url\":\"" + VALID_URL + "\",\"sha256\":\"short\"}";
        assertThrows(IOException.class, () -> AppUpdater.parseManifest(badSha, 15));

        String badUrl = "{\"versionCode\":16,\"versionName\":\"0.7.46\",\"url\":\"https://evil.com/a.apk\",\"sha256\":\"" + VALID_SHA + "\"}";
        assertThrows(IOException.class, () -> AppUpdater.parseManifest(badUrl, 15));
    }

    @Test
    public void computesExpectedSha256Hex() {
        assertEquals(
                "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
                AppUpdater.sha256Hex("hello".getBytes(StandardCharsets.UTF_8))
        );
    }
}
