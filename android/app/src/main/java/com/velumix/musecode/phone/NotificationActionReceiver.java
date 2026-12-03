package com.velumix.musecode.phone;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import org.json.JSONException;

import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Handles quick-action buttons on bot notifications:
 * - Approve / Deny directly from the notification shade via POST /api/sessions/{id}/respond
 * - Stop background alerts from the ongoing watcher notification
 */
public final class NotificationActionReceiver extends BroadcastReceiver {
    static final String ACTION_RESPOND = "com.velumix.musecode.phone.ACTION_NOTIFICATION_RESPOND";
    static final String ACTION_STOP_ALERTS = "com.velumix.musecode.phone.ACTION_NOTIFICATION_STOP_ALERTS";

    static final String EXTRA_GENERATION = "velum_generation";
    static final String EXTRA_REQUEST_ID = "velum_request_id";
    static final String EXTRA_REQUEST_REVISION = "velum_request_revision";
    static final String EXTRA_CHOICE_ID = "velum_choice_id";
    static final String EXTRA_CHOICE_LABEL = "velum_choice_label";
    static final String EXTRA_NOTIFICATION_ID = "velum_notification_id";

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    @Override public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        Context appContext = context.getApplicationContext();

        if (ACTION_STOP_ALERTS.equals(action)) {
            appContext.getSharedPreferences("desktop", Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean(BotNotificationService.PREF_ALERTS_ENABLED, false)
                    .apply();
            BotNotificationService.stop(appContext);
            BotNotificationService.clearAllNotifications(appContext);
            return;
        }

        if (!ACTION_RESPOND.equals(action)) return;

        String origin = intent.getStringExtra(BotNotificationService.EXTRA_ORIGIN);
        String sessionId = intent.getStringExtra(BotNotificationService.EXTRA_SESSION_ID);
        String generation = intent.getStringExtra(EXTRA_GENERATION);
        String requestId = intent.getStringExtra(EXTRA_REQUEST_ID);
        long requestRevision = intent.getLongExtra(EXTRA_REQUEST_REVISION, -1L);
        String choiceId = intent.getStringExtra(EXTRA_CHOICE_ID);
        String choiceLabel = intent.getStringExtra(EXTRA_CHOICE_LABEL);
        int notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, -1);

        if (origin == null || sessionId == null || generation == null || requestId == null
                || choiceId == null || requestRevision < 0) {
            return;
        }

        final DesktopAddress address;
        try {
            address = DesktopAddress.parse(origin);
        } catch (IllegalArgumentException e) {
            return;
        }

        final PendingResult pending = goAsync();
        EXECUTOR.execute(() -> {
            try {
                String cookie = BotNotificationService.readCookie(address);
                if (cookie == null || cookie.isEmpty()) {
                    showToast(appContext, appContext.getString(R.string.notif_action_failed));
                    return;
                }
                int code = postDecision(address, cookie, sessionId, generation, requestId, requestRevision, choiceId);
                NotificationManager manager = appContext.getSystemService(NotificationManager.class);
                if (code == HttpURLConnection.HTTP_OK) {
                    if (manager != null && notificationId > 0) manager.cancel(notificationId);
                    String label = (choiceLabel != null && !choiceLabel.isEmpty()) ? choiceLabel : choiceId;
                    showToast(appContext, appContext.getString(R.string.notif_action_sent, label));
                } else if (code == HttpURLConnection.HTTP_CONFLICT || code == HttpURLConnection.HTTP_NOT_FOUND) {
                    if (manager != null && notificationId > 0) manager.cancel(notificationId);
                    showToast(appContext, appContext.getString(R.string.notif_action_resolved));
                } else {
                    showToast(appContext, appContext.getString(R.string.notif_action_failed));
                }
            } catch (IOException | JSONException e) {
                showToast(appContext, appContext.getString(R.string.notif_action_failed));
            } finally {
                if (pending != null) pending.finish();
            }
        });
    }

    static int postDecision(
            DesktopAddress address,
            String cookie,
            String sessionId,
            String generation,
            String requestId,
            long requestRevision,
            String choiceId) throws IOException, JSONException {
        byte[] payload = BotNotificationTracker
                .buildRespondPayload(generation, requestId, requestRevision, choiceId)
                .getBytes(StandardCharsets.UTF_8);
        String url = address.origin + "/api/sessions/" + Uri.encode(sessionId) + "/respond";
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setRequestMethod("POST");
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(10_000);
        conn.setReadTimeout(12_000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Cookie", cookie);
        conn.setRequestProperty("Origin", address.origin);
        conn.setRequestProperty("X-Muse-Request", "1");
        conn.setRequestProperty("Content-Type", "application/json");
        conn.setRequestProperty("User-Agent", "VelumCodeAndroid/" + BuildConfig.VERSION_NAME);
        try {
            try (OutputStream out = conn.getOutputStream()) {
                out.write(payload);
            }
            return conn.getResponseCode();
        } finally {
            conn.disconnect();
        }
    }

    private static void showToast(Context context, String message) {
        new Handler(Looper.getMainLooper()).post(() ->
                Toast.makeText(context, message, Toast.LENGTH_SHORT).show());
    }
}
