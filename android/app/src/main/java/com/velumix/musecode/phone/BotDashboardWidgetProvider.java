package com.velumix.musecode.phone;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.text.format.DateFormat;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONException;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.util.Date;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Android home screen Bot Activity Dashboard widget.
 * Displays live bot status (awaiting approval, working, completed, failed), updates in real time
 * from BotNotificationService SSE events and on-demand Refresh taps (with multi-transport failover),
 * and lets users jump straight into any bot chat, Live Bot Dashboard, or Kanban board.
 */
public final class BotDashboardWidgetProvider extends AppWidgetProvider {
    static final String ACTION_REFRESH = "com.velumix.musecode.phone.WIDGET_REFRESH";

    private static final int COLOR_AMBER = 0xFFF59E0B;
    private static final int COLOR_BLUE = 0xFF4285F4;
    private static final int COLOR_GREEN = 0xFF22C55E;
    private static final int COLOR_RED = 0xFFEF4444;
    private static final int COLOR_MUTED = 0xFF9CA3AF;

    private static final int[] ROW_IDS = { R.id.widget_row_0, R.id.widget_row_1, R.id.widget_row_2 };
    private static final int[] DOT_IDS = { R.id.widget_dot_0, R.id.widget_dot_1, R.id.widget_dot_2 };
    private static final int[] ACTOR_IDS = { R.id.widget_actor_0, R.id.widget_actor_1, R.id.widget_actor_2 };
    private static final int[] TITLE_IDS = { R.id.widget_title_0, R.id.widget_title_1, R.id.widget_title_2 };
    private static final int[] STATE_IDS = { R.id.widget_state_0, R.id.widget_state_1, R.id.widget_state_2 };

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        renderAll(context, manager, widgetIds);
        refreshInBackground(context, null);
    }

    @Override public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (context == null || intent == null) return;
        if (ACTION_REFRESH.equals(intent.getAction())) {
            PendingResult pending = goAsync();
            refreshInBackground(context.getApplicationContext(), pending);
        }
    }

    static void publishSnapshot(
            Context context,
            DesktopAddress address,
            List<BotNotificationTracker.SessionSnapshot> sessions) {
        if (context == null || sessions == null) return;
        BotWidgetStore.DashboardState state = BotWidgetStore.buildFromSessions(
                sessions, shortTransportLabel(address), System.currentTimeMillis());
        BotWidgetStore.save(context, state);
        redrawIfPresent(context);
    }

    static void publishOffline(Context context) {
        if (context == null) return;
        BotWidgetStore.markOffline(context);
        redrawIfPresent(context);
    }

    static void clear(Context context) {
        if (context == null) return;
        BotWidgetStore.clear(context);
        redrawIfPresent(context);
    }

    static void triggerRefresh(Context context) {
        if (context == null) return;
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, BotDashboardWidgetProvider.class));
        if (ids == null || ids.length == 0) return;
        refreshInBackground(context.getApplicationContext(), null);
    }

    private static void redrawIfPresent(Context context) {
        try {
            AppWidgetManager manager = AppWidgetManager.getInstance(context);
            int[] ids = manager.getAppWidgetIds(new ComponentName(context, BotDashboardWidgetProvider.class));
            if (ids != null && ids.length > 0) {
                renderAll(context, manager, ids);
            }
        } catch (RuntimeException ignored) { }
    }

    private static void refreshInBackground(Context context, PendingResult pending) {
        if ("robolectric".equalsIgnoreCase(android.os.Build.FINGERPRINT)) {
            if (pending != null) pending.finish();
            return;
        }
        EXECUTOR.execute(() -> {
            try {
                SharedPreferences prefs = context.getSharedPreferences("desktop", Context.MODE_PRIVATE);
                String origin = prefs.getString("origin", null);
                if (origin == null) {
                    BotWidgetStore.clear(context);
                    redrawIfPresent(context);
                    return;
                }
                DesktopAddress address;
                try {
                    address = DesktopAddress.parse(origin);
                } catch (IllegalArgumentException e) {
                    BotWidgetStore.clear(context);
                    redrawIfPresent(context);
                    return;
                }

                if (!fetchAndPublish(context, address)) {
                    DesktopAddress failover = TransportFailover.findBackgroundFailover(
                            prefs, address, TransportFailover.LIVE_PROBE);
                    if (failover == null || !fetchAndPublish(context, failover)) {
                        BotWidgetStore.markOffline(context);
                        redrawIfPresent(context);
                    } else {
                        TransportFailover.remember(prefs, failover);
                    }
                }
            } finally {
                if (pending != null) pending.finish();
            }
        });
    }

    private static boolean fetchAndPublish(Context context, DesktopAddress address) {
        String cookie = BotNotificationService.readCookie(address);
        if (cookie == null || cookie.isEmpty()) return false;
        HttpURLConnection conn = null;
        try {
            conn = BotNotificationService.openGet(address, "/api/sessions", cookie, 10_000);
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_UNAUTHORIZED) {
                BotWidgetStore.clear(context);
                redrawIfPresent(context);
                return true;
            }
            if (code != HttpURLConnection.HTTP_OK) return false;
            String body = BotNotificationService.readBounded(conn.getInputStream(), 512 * 1024);
            List<BotNotificationTracker.SessionSnapshot> sessions = BotNotificationTracker.parseSessions(body);
            publishSnapshot(context, address, sessions);
            return true;
        } catch (IOException | JSONException e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    static RemoteViews buildRemoteViews(Context context, BotWidgetStore.DashboardState state) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_bot_dashboard);

        // Header tap opens main app.
        PendingIntent openApp = PendingIntent.getActivity(
                context, 900,
                new Intent(context, MainActivity.class)
                        .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.widget_header, openApp);
        views.setOnClickPendingIntent(R.id.widget_empty, openApp);

        // Refresh button broadcasts ACTION_REFRESH.
        PendingIntent refreshIntent = PendingIntent.getBroadcast(
                context, 901,
                new Intent(context, BotDashboardWidgetProvider.class).setAction(ACTION_REFRESH),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.widget_refresh, refreshIntent);

        // Footer quick-jump buttons.
        PendingIntent liveIntent = PendingIntent.getActivity(
                context, 902,
                new Intent(context, MainActivity.class)
                        .setAction(MainActivity.SHORTCUT_LIVE)
                        .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.widget_btn_live, liveIntent);

        PendingIntent kanbanIntent = PendingIntent.getActivity(
                context, 903,
                new Intent(context, MainActivity.class)
                        .setAction(MainActivity.SHORTCUT_KANBAN)
                        .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.widget_btn_kanban, kanbanIntent);

        if (state == null) {
            views.setTextViewText(R.id.widget_badge, context.getString(R.string.widget_status_unpaired));
            views.setTextColor(R.id.widget_badge, COLOR_MUTED);
            views.setViewVisibility(R.id.widget_empty, View.VISIBLE);
            views.setTextViewText(R.id.widget_empty, context.getString(R.string.widget_empty));
            views.setViewVisibility(R.id.widget_rows, View.GONE);
            views.setTextViewText(R.id.widget_footer, context.getString(R.string.widget_footer_tap));
            return views;
        }

        // Top summary badge.
        if (!state.online) {
            views.setTextViewText(R.id.widget_badge, context.getString(R.string.widget_status_offline));
            views.setTextColor(R.id.widget_badge, COLOR_MUTED);
        } else if (state.waitingCount > 0) {
            views.setTextViewText(R.id.widget_badge,
                    context.getString(R.string.widget_badge_waiting, state.waitingCount));
            views.setTextColor(R.id.widget_badge, COLOR_AMBER);
        } else if (state.workingCount > 0) {
            views.setTextViewText(R.id.widget_badge,
                    context.getString(R.string.widget_badge_working, state.workingCount));
            views.setTextColor(R.id.widget_badge, COLOR_BLUE);
        } else {
            views.setTextViewText(R.id.widget_badge, context.getString(R.string.widget_status_idle));
            views.setTextColor(R.id.widget_badge, COLOR_GREEN);
        }

        if (state.rows.isEmpty()) {
            views.setViewVisibility(R.id.widget_empty, View.VISIBLE);
            views.setTextViewText(R.id.widget_empty, context.getString(R.string.widget_no_sessions));
            views.setViewVisibility(R.id.widget_rows, View.GONE);
        } else {
            views.setViewVisibility(R.id.widget_empty, View.GONE);
            views.setViewVisibility(R.id.widget_rows, View.VISIBLE);
            for (int i = 0; i < BotWidgetStore.MAX_ROWS; i++) {
                if (i < state.rows.size()) {
                    BotWidgetStore.Row row = state.rows.get(i);
                    views.setViewVisibility(ROW_IDS[i], View.VISIBLE);
                    views.setTextViewText(ACTOR_IDS[i], row.actorName);
                    views.setTextViewText(TITLE_IDS[i], row.title);
                    int color = statusColor(row);
                    views.setInt(DOT_IDS[i], "setColorFilter", color);
                    views.setTextViewText(STATE_IDS[i], statusLabel(context, row));
                    views.setTextColor(STATE_IDS[i], color);

                    PendingIntent rowIntent = PendingIntent.getActivity(
                            context, 910 + i,
                            new Intent(context, MainActivity.class)
                                    .putExtra(BotNotificationService.EXTRA_SESSION_ID, row.sessionId)
                                    .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP),
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                    views.setOnClickPendingIntent(ROW_IDS[i], rowIntent);
                } else {
                    views.setViewVisibility(ROW_IDS[i], View.GONE);
                }
            }
        }

        String time = state.updatedAtMs > 0
                ? DateFormat.getTimeFormat(context).format(new Date(state.updatedAtMs))
                : "";
        String footer = !state.transportLabel.isEmpty() && !time.isEmpty()
                ? state.transportLabel + " · " + time
                : !time.isEmpty() ? context.getString(R.string.widget_updated, time)
                : context.getString(R.string.widget_footer_tap);
        views.setTextViewText(R.id.widget_footer, footer);
        return views;
    }

    private static void renderAll(Context context, AppWidgetManager manager, int[] widgetIds) {
        BotWidgetStore.DashboardState state = BotWidgetStore.load(context);
        RemoteViews views = buildRemoteViews(context, state);
        for (int id : widgetIds) {
            manager.updateAppWidget(id, views);
        }
    }

    private static int statusColor(BotWidgetStore.Row row) {
        if ("awaiting_review".equals(row.status)) return COLOR_AMBER;
        if (row.running) return COLOR_BLUE;
        if ("failed".equals(row.status) || "blocked".equals(row.status)) return COLOR_RED;
        if ("completed".equals(row.status)) return COLOR_GREEN;
        return COLOR_MUTED;
    }

    private static String statusLabel(Context context, BotWidgetStore.Row row) {
        if ("awaiting_review".equals(row.status)) return context.getString(R.string.widget_row_approval);
        if (row.running) return context.getString(R.string.widget_row_working);
        if ("failed".equals(row.status)) return context.getString(R.string.widget_row_failed);
        if ("blocked".equals(row.status)) return context.getString(R.string.widget_row_blocked);
        if ("completed".equals(row.status)) return context.getString(R.string.widget_row_done);
        return context.getString(R.string.widget_row_ready);
    }

    private static String shortTransportLabel(DesktopAddress address) {
        if (address == null) return "";
        if (address.usb) return "USB";
        if (address.lan) return "Local Wi-Fi";
        if (address.tunnel) return "Anywhere";
        return "Tailscale";
    }
}
