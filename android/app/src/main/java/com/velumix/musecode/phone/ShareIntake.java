package com.velumix.musecode.phone;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.util.Base64;

import androidx.core.content.FileProvider;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;

/**
 * Safely extracts text, URLs, and images shared to Velum Code via Android's Share Sheet
 * (ACTION_SEND), and manages temporary camera capture files in the app's private cache.
 */
final class ShareIntake {
    static final int MAX_SHARED_TEXT_CHARS = 12_000;
    static final int MAX_SHARED_IMAGE_BYTES = 8 * 1024 * 1024;

    static final class SharedPayload {
        final String text;
        final String imageName;
        final String imageDataUrl;
        final int imageSize;

        SharedPayload(String text, String imageName, String imageDataUrl, int imageSize) {
            this.text = text;
            this.imageName = imageName;
            this.imageDataUrl = imageDataUrl;
            this.imageSize = imageSize;
        }

        boolean isEmpty() {
            return (text == null || text.isEmpty()) && (imageDataUrl == null || imageDataUrl.isEmpty());
        }
    }

    private ShareIntake() {}

    static boolean isAllowedImageMime(String mime) {
        if (mime == null) return false;
        String lower = mime.trim().toLowerCase(Locale.ROOT);
        return "image/png".equals(lower)
                || "image/jpeg".equals(lower)
                || "image/webp".equals(lower)
                || "image/gif".equals(lower);
    }

    static String extractSharedText(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return null;
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        String cleanSubject = subject != null ? subject.trim() : "";
        String cleanText = text != null ? text.trim() : "";
        if (cleanSubject.isEmpty() && cleanText.isEmpty()) return null;
        String combined;
        if (cleanSubject.isEmpty()) {
            combined = cleanText;
        } else if (cleanText.isEmpty() || cleanText.startsWith(cleanSubject)) {
            combined = cleanText.isEmpty() ? cleanSubject : cleanText;
        } else {
            combined = cleanSubject + "\n" + cleanText;
        }
        if (combined.length() > MAX_SHARED_TEXT_CHARS) {
            combined = combined.substring(0, MAX_SHARED_TEXT_CHARS);
        }
        return combined;
    }

    @SuppressWarnings("deprecation")
    static Uri extractSharedImageUri(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return null;
        String type = intent.getType();
        if (type == null || !type.toLowerCase(Locale.ROOT).startsWith("image/")) return null;
        Uri uri = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class)
                : intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (uri == null || !"content".equals(uri.getScheme())) return null;
        return uri;
    }

    static SharedPayload readSharedImage(Context context, Uri uri, String companionText) throws IOException {
        if (context == null || uri == null || !"content".equals(uri.getScheme())) {
            throw new IOException("Unsupported image source.");
        }
        ContentResolver resolver = context.getContentResolver();
        String mime = resolver.getType(uri);
        if (!isAllowedImageMime(mime)) {
            throw new IOException("Only PNG, JPEG, WebP, or GIF images can be shared.");
        }
        String name = resolveDisplayName(resolver, uri, mime);
        byte[] bytes;
        try (InputStream raw = resolver.openInputStream(uri)) {
            if (raw == null) throw new IOException("Could not open shared image.");
            try (InputStream in = new BufferedInputStream(raw)) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16 * 1024];
                int read;
                while ((read = in.read(buf)) != -1) {
                    if (out.size() + read > MAX_SHARED_IMAGE_BYTES) {
                        throw new IOException("Shared image is larger than 8 MB.");
                    }
                    out.write(buf, 0, read);
                }
                bytes = out.toByteArray();
            }
        } catch (SecurityException e) {
            throw new IOException("Permission denied reading shared image.", e);
        }
        if (bytes.length == 0) {
            throw new IOException("Shared image is empty.");
        }
        String dataUrl = "data:" + mime.trim().toLowerCase(Locale.ROOT) + ";base64,"
                + Base64.encodeToString(bytes, Base64.NO_WRAP);
        return new SharedPayload(companionText, name, dataUrl, bytes.length);
    }

    static Uri createCameraCaptureUri(Context context) throws IOException {
        File dir = new File(context.getCacheDir(), "camera");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Could not create camera cache folder.");
        }
        cleanupOldCameraCaptures(dir);
        File photo = new File(dir, "capture_" + System.currentTimeMillis() + ".jpg");
        return FileProvider.getUriForFile(context, context.getPackageName() + ".updater", photo);
    }

    static void cleanupCameraCache(Context context) {
        File dir = new File(context.getCacheDir(), "camera");
        cleanupOldCameraCaptures(dir);
    }

    private static void cleanupOldCameraCaptures(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - (30L * 60L * 1000L);
        for (File file : files) {
            if (file.lastModified() < cutoff) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        }
    }

    private static String resolveDisplayName(ContentResolver resolver, Uri uri, String mime) {
        String candidate = null;
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) candidate = cursor.getString(idx);
            }
        } catch (RuntimeException ignored) { }
        if (candidate != null) {
            candidate = sanitizeFilename(candidate);
            if (!candidate.isEmpty()) return candidate;
        }
        String ext = "image/jpeg".equalsIgnoreCase(mime) ? "jpg"
                : "image/webp".equalsIgnoreCase(mime) ? "webp"
                : "image/gif".equalsIgnoreCase(mime) ? "gif"
                : "png";
        return "shared_image." + ext;
    }

    static String sanitizeFilename(String raw) {
        if (raw == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < raw.length() && sb.length() < 80; i++) {
            char c = raw.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
                    || c == '-' || c == '_' || c == '.') {
                sb.append(c);
            } else if (c == ' ') {
                sb.append('_');
            }
        }
        return sb.toString().replaceAll("^\\.+", "");
    }
}
