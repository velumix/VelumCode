package com.velumix.musecode.phone;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.webkit.CookieManager;

import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONException;

import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Lightweight background watcher listening to the paired desktop's /api/events SSE stream
 * and /api/sessions endpoint to deliver local Android notifications for bot approvals and
 * completed/failed turns. No external push servers are used; all traffic stays on the
 * paired private desktop origin.
 */
public final class BotNotificationService extends Service {
    static final String CHANNEL_APPROVALS = "velum_approvals";
    static final String CHANNEL_TURNS = "velum_turns";
    static final String CHANNEL_WATCHER = "velum_watcher";

    static final String EXTRA_ORIGIN = "velum_origin";
    static final String EXTRA_SESSION_ID = "velum_session_id";
    static final String ACTION_START = "com.velumix.musecode.phone.ACTION_START_WATCHER";
    static final String ACTION_STOP = "com.velumix.musecode.phone.ACTION_STOP_WATCHER";
    static final String PREF_ALERTS_ENABLED = "alerts_enabled";
    static final String PREF_ALERTS_PROMPTED = "alerts_prompted";

    private static final int MAX_JSON_BYTES = 512 * 1024;
    private static final int CONNECT_TIMEOUT_MS = 12_000;
    private static final int READ_TIMEOUT_MS = 15_000;
    private static final int SSE_READ_TIMEOUT_MS = 35_000;

    private static volatile boolean appForeground;

    private final BotNotificationTracker tracker = new BotNotificationTracker();
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final Object wakeLockObj = new Object();

    private volatile DesktopAddress currentAddress;
    private volatile HttpURLConnection activeStream;
    private volatile boolean deviceControl;
    private volatile String lastOngoingText = "";
    private Thread workerThread;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;

    static void setAppForeground(Context context, boolean foreground) {
        appForeground = foreground;
        if (foreground && context != null) {
            clearTransientNotifications(context);
        }
    }

    static boolean isAppForeground() {
        return appForeground;
    }

    static boolean hasNotificationPermission(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true;
        return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
    }

    static void ensureChannels(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;

        NotificationChannel approvals = new NotificationChannel(
                CHANNEL_APPROVALS,
                context.getString(R.string.notif_channel_approvals),
                NotificationManager.IMPORTANCE_HIGH);
        approvals.setDescription(context.getString(R.string.notif_channel_approvals_desc));
        approvals.enableVibration(true);
        manager.createNotificationChannel(approvals);

        NotificationChannel turns = new NotificationChannel(
                CHANNEL_TURNS,
                context.getString(R.string.notif_channel_turns),
                NotificationManager.IMPORTANCE_DEFAULT);
        turns.setDescription(context.getString(R.string.notif_channel_turns_desc));
        manager.createNotificationChannel(turns);

        NotificationChannel watcher = new NotificationChannel(
                CHANNEL_WATCHER,
                context.getString(R.string.notif_channel_watcher),
                NotificationManager.IMPORTANCE_MIN);
        watcher.setDescription(context.getString(R.string.notif_channel_watcher_desc));
        watcher.setShowBadge(false);
        manager.createNotificationChannel(watcher);
    }

    static void sync(Context context, String origin, boolean enabled) {
        if (context == null) return;
        if (!enabled || origin == null || !hasNotificationPermission(context)) {
            stop(context);
            return;
        }
        try {
            DesktopAddress.parse(origin);
        } catch (IllegalArgumentException e) {
            stop(context);
            return;
        }
        ensureChannels(context);
        Intent intent = new Intent(context, BotNotificationService.class)
                .setAction(ACTION_START)
                .putExtra(EXTRA_ORIGIN, origin);
        try {
            ContextCompat.startForegroundService(context, intent);
        } catch (RuntimeException ignored) {
            // Android 12+ may restrict starting foreground services if the app already left foreground.
        }
    }

    static void stop(Context context) {
        if (context == null) return;
        try {
            context.stopService(new Intent(context, BotNotificationService.class));
        } catch (RuntimeException ignored) { }
    }

    static void clearAllNotifications(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) {
            manager.cancelAll();
        }
    }

    private static void clearTransientNotifications(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        for (android.service.notification.StatusBarNotification active : manager.getActiveNotifications()) {
            if (active.getId() != BotNotificationTracker.ONGOING_NOTIFICATION_ID) {
                manager.cancel(active.getId());
            }
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        ensureChannels(this);
        registerNetworkWakeup();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            startForegroundNow(getString(R.string.notif_watcher_stopping));
            stopSelf();
            return START_NOT_STICKY;
        }

        String origin = intent != null ? intent.getStringExtra(EXTRA_ORIGIN) : null;
        if (origin == null) {
            origin = getSharedPreferences("desktop", MODE_PRIVATE).getString("origin", null);
        }
        boolean enabled = getSharedPreferences("desktop", MODE_PRIVATE).getBoolean(PREF_ALERTS_ENABLED, true);

        startForegroundNow(getString(R.string.notif_watcher_idle));

        if (!enabled || origin == null || !hasNotificationPermission(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        final DesktopAddress parsed;
        try {
            parsed = DesktopAddress.parse(origin);
        } catch (IllegalArgumentException e) {
            stopSelf();
            return START_NOT_STICKY;
        }

        DesktopAddress previousAddress = currentAddress;
        if (previousAddress != null && !previousAddress.origin.equals(parsed.origin)) {
            tracker.reset();
            deviceControl = false;
            currentAddress = parsed;
            closeActiveStream();
            wakeWorker();
        } else {
            currentAddress = parsed;
        }

        if (running.compareAndSet(false, true)) {
            workerThread = new Thread(this::watchLoop, "velum-notif-watcher");
            workerThread.setDaemon(true);
            workerThread.start();
        } else {
            wakeWorker();
        }
        return START_REDELIVER_INTENT;
    }

    @Override public void onTimeout(int startId, int fgsType) {
        // Android 15+ dataSync foreground service time limit: stop cleanly to avoid RemoteServiceException.
        stopSelf();
    }

    @Override public IBinder onBind(Intent intent) {
        return null;
    }

    @Override public void onDestroy() {
        running.set(false);
        unregisterNetworkWakeup();
        closeActiveStream();
        wakeWorker();
        if (workerThread != null) {
            workerThread.interrupt();
            workerThread = null;
        }
        super.onDestroy();
    }

    private void startForegroundNow(String text) {
        lastOngoingText = text;
        Notification notification = buildOngoingNotification(text);
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
                ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                : 0;
        ServiceCompat.startForeground(this, BotNotificationTracker.ONGOING_NOTIFICATION_ID, notification, type);
    }

    private void updateOngoingText(String text) {
        if (text.equals(lastOngoingText)) return;
        lastOngoingText = text;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null && hasNotificationPermission(this)) {
            manager.notify(BotNotificationTracker.ONGOING_NOTIFICATION_ID, buildOngoingNotification(text));
        }
    }

    private Notification buildOngoingNotification(String text) {
        Intent openIntent = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPending = PendingIntent.getActivity(
                this, 100, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent stopIntent = new Intent(this, NotificationActionReceiver.class)
                .setAction(NotificationActionReceiver.ACTION_STOP_ALERTS);
        PendingIntent stopPending = PendingIntent.getBroadcast(
                this, 101, stopIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        return new NotificationCompat.Builder(this, CHANNEL_WATCHER)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(ContextCompat.getColor(this, R.color.muse_blue))
                .setContentTitle(getString(R.string.app_name))
                .setContentText(text)
                .setOngoing(true)
                .setSilent(true)
                .setOnlyAlertOnce(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setContentIntent(openPending)
                .addAction(0, getString(R.string.notif_stop_alerts), stopPending)
                .build();
    }

    private void watchLoop() {
        long backoffMs = 3_000L;
        while (running.get()) {
            DesktopAddress address = currentAddress;
            if (address == null) {
                stopSelf();
                return;
            }
            String cookie = readCookie(address);
            if (cookie == null || cookie.isEmpty()) {
                if (tryFailover(address)) {
                    backoffMs = 3_000L;
                    continue;
                }
                updateOngoingText(getString(R.string.notif_watcher_waiting_pair));
                sleepInterruptibly(5_000L);
                continue;
            }

            try {
                int meCode = refreshDeviceControl(address, cookie);
                if (meCode == HttpURLConnection.HTTP_UNAUTHORIZED) {
                    clearAllNotifications(this);
                    BotDashboardWidgetProvider.clear(this);
                    stopSelf();
                    return;
                }
                if (meCode != HttpURLConnection.HTTP_OK) {
                    if (tryFailover(address)) {
                        backoffMs = 3_000L;
                        continue;
                    }
                    BotDashboardWidgetProvider.publishOffline(this);
                    updateOngoingText(getString(R.string.notif_watcher_reconnecting));
                    sleepInterruptibly(backoffMs);
                    backoffMs = Math.min(20_000L, backoffMs * 2);
                    continue;
                }

                if (!pollSessions(address, cookie)) {
                    clearAllNotifications(this);
                    BotDashboardWidgetProvider.clear(this);
                    stopSelf();
                    return;
                }
                backoffMs = 3_000L;

                // Hold open the lightweight SSE stream and re-poll on every change event.
                boolean revoked = listenEvents(address, cookie);
                if (revoked) {
                    clearAllNotifications(this);
                    BotDashboardWidgetProvider.clear(this);
                    stopSelf();
                    return;
                }
            } catch (IOException e) {
                if (!running.get()) return;
                if (tryFailover(address)) {
                    backoffMs = 3_000L;
                    continue;
                }
                BotDashboardWidgetProvider.publishOffline(this);
                updateOngoingText(getString(R.string.notif_watcher_reconnecting));
                sleepInterruptibly(backoffMs);
                backoffMs = Math.min(20_000L, backoffMs * 2);
            } catch (JSONException e) {
                sleepInterruptibly(5_000L);
            }
        }
    }

    private boolean tryFailover(DesktopAddress failed) {
        android.content.SharedPreferences prefs = getSharedPreferences("desktop", MODE_PRIVATE);
        DesktopAddress alternate = TransportFailover.findBackgroundFailover(prefs, failed, TransportFailover.LIVE_PROBE);
        if (alternate == null || alternate.origin.equals(failed.origin)) {
            return false;
        }
        currentAddress = alternate;
        TransportFailover.remember(prefs, alternate);
        deviceControl = false;
        return true;
    }

    private int refreshDeviceControl(DesktopAddress address, String cookie) throws IOException {
        HttpURLConnection conn = openGet(address, "/api/me", cookie, READ_TIMEOUT_MS);
        try {
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_OK) {
                String body = readBounded(conn.getInputStream(), MAX_JSON_BYTES);
                deviceControl = BotNotificationTracker.parseDeviceControl(body);
            }
            return code;
        } finally {
            conn.disconnect();
        }
    }

    /** Returns false if unauthorized/revoked (caller should stop watcher). */
    private boolean pollSessions(DesktopAddress address, String cookie) throws IOException, JSONException {
        HttpURLConnection conn = openGet(address, "/api/sessions", cookie, READ_TIMEOUT_MS);
        final String body;
        try {
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_UNAUTHORIZED) return false;
            if (code != HttpURLConnection.HTTP_OK) {
                throw new IOException("Sessions HTTP " + code);
            }
            body = readBounded(conn.getInputStream(), MAX_JSON_BYTES);
        } finally {
            conn.disconnect();
        }

        List<BotNotificationTracker.SessionSnapshot> sessions = BotNotificationTracker.parseSessions(body);
        BotDashboardWidgetProvider.publishSnapshot(this, address, sessions);
        BotNotificationTracker.Summary summary = tracker.update(sessions, appForeground);
        updateOngoingSummary(summary);

        for (BotNotificationTracker.Event event : summary.events) {
            handleTrackerEvent(address, cookie, event);
        }
        return true;
    }

    /** Returns true if the server sent a "revoked" SSE event. */
    private boolean listenEvents(DesktopAddress address, String cookie) throws IOException, JSONException {
        HttpURLConnection conn = openGet(address, "/api/events", cookie, SSE_READ_TIMEOUT_MS);
        conn.setRequestProperty("Accept", "text/event-stream");
        activeStream = conn;
        try {
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_UNAUTHORIZED) return true;
            if (code != HttpURLConnection.HTTP_OK) {
                throw new IOException("Events HTTP " + code);
            }
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String eventType = "";
                String line;
                while (running.get() && (line = reader.readLine()) != null) {
                    if (line.startsWith("event:")) {
                        eventType = line.substring(6).trim();
                    } else if (line.isEmpty()) {
                        if ("revoked".equals(eventType)) {
                            return true;
                        }
                        if ("change".equals(eventType)) {
                            String freshCookie = readCookie(address);
                            if (freshCookie == null || freshCookie.isEmpty()) return false;
                            if (!pollSessions(address, freshCookie)) return true;
                        }
                        eventType = "";
                    }
                }
            }
            return false;
        } finally {
            if (activeStream == conn) activeStream = null;
            conn.disconnect();
        }
    }

    private void handleTrackerEvent(
            DesktopAddress address,
            String cookie,
            BotNotificationTracker.Event event) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || !hasNotificationPermission(this)) return;

        switch (event.kind) {
            case CLEAR_APPROVAL:
                manager.cancel(BotNotificationTracker.approvalNotificationId(event.session.id));
                break;
            case CHECK_INTERACTION:
                notifyPendingInteraction(manager, address, cookie, event.session);
                break;
            case TURN_COMPLETED:
                postTurnNotification(manager, event.session, false);
                break;
            case TURN_FAILED:
                postTurnNotification(manager, event.session, true);
                break;
        }
    }

    private void notifyPendingInteraction(
            NotificationManager manager,
            DesktopAddress address,
            String cookie,
            BotNotificationTracker.SessionSnapshot session) {
        BotNotificationTracker.PendingInteraction interaction = null;
        try {
            String path = "/api/sessions/" + Uri.encode(session.id) + "?after=" + session.revision;
            HttpURLConnection conn = openGet(address, path, cookie, READ_TIMEOUT_MS);
            try {
                if (conn.getResponseCode() == HttpURLConnection.HTTP_OK) {
                    String body = readBounded(conn.getInputStream(), MAX_JSON_BYTES);
                    interaction = BotNotificationTracker.parsePendingInteraction(body);
                }
            } finally {
                conn.disconnect();
            }
        } catch (IOException | JSONException ignored) { }

        if (interaction == null) return;
        if (!tracker.shouldNotifyInteraction(session.id, interaction)) return;

        int notifId = BotNotificationTracker.approvalNotificationId(session.id);
        String title = interaction.isApproval()
                ? getString(R.string.notif_approval_title, session.actorName)
                : getString(R.string.notif_question_title, session.actorName);
        String body = BotNotificationTracker.formatInteractionBody(interaction, session.title);

        PendingIntent openPending = sessionOpenIntent(session.id, notifId);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_APPROVALS)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(ContextCompat.getColor(this, R.color.muse_blue))
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setSubText(session.title)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(openPending);

        if (deviceControl && interaction.hasQuickActions()) {
            builder.addAction(
                    0,
                    interaction.allowLabel,
                    respondActionIntent(address.origin, session.id, interaction,
                            interaction.allowChoiceId, interaction.allowLabel, notifId, notifId * 2));
            builder.addAction(
                    0,
                    interaction.denyLabel,
                    respondActionIntent(address.origin, session.id, interaction,
                            interaction.denyChoiceId, interaction.denyLabel, notifId, notifId * 2 + 1));
        }

        manager.notify(notifId, builder.build());
    }

    private void postTurnNotification(
            NotificationManager manager,
            BotNotificationTracker.SessionSnapshot session,
            boolean failed) {
        int notifId = BotNotificationTracker.turnNotificationId(session.id);
        String title = failed
                ? ("blocked".equals(session.status)
                        ? getString(R.string.notif_turn_blocked_title, session.actorName)
                        : getString(R.string.notif_turn_failed_title, session.actorName))
                : getString(R.string.notif_turn_done_title, session.actorName);
        String body = session.title;

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_TURNS)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(ContextCompat.getColor(this, R.color.muse_blue))
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setContentIntent(sessionOpenIntent(session.id, notifId))
                .build();

        manager.notify(notifId, notification);
    }

    private PendingIntent sessionOpenIntent(String sessionId, int requestCode) {
        Intent intent = new Intent(this, MainActivity.class)
                .putExtra(EXTRA_SESSION_ID, sessionId)
                .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(
                this, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private PendingIntent respondActionIntent(
            String origin,
            String sessionId,
            BotNotificationTracker.PendingInteraction interaction,
            String choiceId,
            String choiceLabel,
            int notifId,
            int requestCode) {
        Intent intent = new Intent(this, NotificationActionReceiver.class)
                .setAction(NotificationActionReceiver.ACTION_RESPOND)
                .putExtra(EXTRA_ORIGIN, origin)
                .putExtra(EXTRA_SESSION_ID, sessionId)
                .putExtra(NotificationActionReceiver.EXTRA_GENERATION, interaction.generation)
                .putExtra(NotificationActionReceiver.EXTRA_REQUEST_ID, interaction.requestId)
                .putExtra(NotificationActionReceiver.EXTRA_REQUEST_REVISION, interaction.requestRevision)
                .putExtra(NotificationActionReceiver.EXTRA_CHOICE_ID, choiceId)
                .putExtra(NotificationActionReceiver.EXTRA_CHOICE_LABEL, choiceLabel)
                .putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_ID, notifId);
        return PendingIntent.getBroadcast(
                this, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void updateOngoingSummary(BotNotificationTracker.Summary summary) {
        if (summary.waitingCount > 0) {
            updateOngoingText(summary.waitingCount == 1
                    ? getString(R.string.notif_watcher_waiting_one)
                    : getString(R.string.notif_watcher_waiting_many, summary.waitingCount));
        } else if (summary.workingCount > 0) {
            updateOngoingText(summary.workingCount == 1
                    ? getString(R.string.notif_watcher_working_one)
                    : getString(R.string.notif_watcher_working_many, summary.workingCount));
        } else {
            updateOngoingText(getString(R.string.notif_watcher_idle));
        }
    }

    private void registerNetworkWakeup() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            if (cm == null) return;
            ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network network) {
                    wakeWorker();
                }
                @Override public void onLost(Network network) {
                    closeActiveStream();
                    wakeWorker();
                }
            };
            cm.registerDefaultNetworkCallback(cb);
            connectivityManager = cm;
            networkCallback = cb;
        } catch (RuntimeException ignored) { }
    }

    private void unregisterNetworkWakeup() {
        if (connectivityManager != null && networkCallback != null) {
            try { connectivityManager.unregisterNetworkCallback(networkCallback); }
            catch (RuntimeException ignored) { }
            networkCallback = null;
        }
    }

    private void closeActiveStream() {
        HttpURLConnection conn = activeStream;
        activeStream = null;
        if (conn != null) {
            try { conn.disconnect(); } catch (RuntimeException ignored) { }
        }
    }

    private void wakeWorker() {
        synchronized (wakeLockObj) {
            wakeLockObj.notifyAll();
        }
    }

    private void sleepInterruptibly(long ms) {
        synchronized (wakeLockObj) {
            if (!running.get()) return;
            try { wakeLockObj.wait(ms); }
            catch (InterruptedException ignored) { }
        }
    }

    static String readCookie(DesktopAddress address) {
        try {
            return CookieManager.getInstance().getCookie(address.origin + "/");
        } catch (RuntimeException e) {
            return null;
        }
    }

    static HttpURLConnection openGet(DesktopAddress address, String path, String cookie, int readTimeoutMs) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(address.origin + path).openConnection();
        conn.setRequestMethod("GET");
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
        conn.setReadTimeout(readTimeoutMs);
        conn.setRequestProperty("Cookie", cookie);
        conn.setRequestProperty("User-Agent", "VelumCodeAndroid/" + BuildConfig.VERSION_NAME);
        return conn;
    }

    static String readBounded(InputStream input, int maxBytes) throws IOException {
        try (InputStream in = new BufferedInputStream(input)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int read;
            while ((read = in.read(buf)) != -1) {
                if (out.size() + read > maxBytes) {
                    throw new IOException("Desktop response exceeded size limit.");
                }
                out.write(buf, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
