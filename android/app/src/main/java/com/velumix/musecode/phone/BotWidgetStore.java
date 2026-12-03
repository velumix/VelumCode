package com.velumix.musecode.phone;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Persists and prioritizes the latest bot activity snapshot for the Android home screen
 * dashboard widget. Cleared immediately when the phone disconnects or is revoked.
 */
final class BotWidgetStore {
    static final int MAX_ROWS = 3;
    private static final String PREFS_NAME = "widget_dashboard";
    private static final String KEY_STATE = "state_json";

    static final class Row {
        final String sessionId;
        final String actorName;
        final String title;
        final boolean running;
        final String status;
        final long revision;

        Row(String sessionId, String actorName, String title, boolean running, String status, long revision) {
            this.sessionId = sessionId;
            this.actorName = actorName;
            this.title = title;
            this.running = running;
            this.status = status;
            this.revision = revision;
        }
    }

    static final class DashboardState {
        final boolean online;
        final int workingCount;
        final int waitingCount;
        final String transportLabel;
        final long updatedAtMs;
        final List<Row> rows;

        DashboardState(
                boolean online,
                int workingCount,
                int waitingCount,
                String transportLabel,
                long updatedAtMs,
                List<Row> rows) {
            this.online = online;
            this.workingCount = workingCount;
            this.waitingCount = waitingCount;
            this.transportLabel = transportLabel;
            this.updatedAtMs = updatedAtMs;
            this.rows = rows;
        }
    }

    private BotWidgetStore() {}

    static DashboardState buildFromSessions(
            List<BotNotificationTracker.SessionSnapshot> sessions,
            String transportLabel,
            long nowMs) {
        int working = 0;
        int waiting = 0;
        List<Row> all = new ArrayList<>(sessions.size());
        for (BotNotificationTracker.SessionSnapshot s : sessions) {
            if ("awaiting_review".equals(s.status)) {
                waiting++;
            } else if (s.running) {
                working++;
            }
            all.add(new Row(s.id, s.actorName, s.title, s.running, s.status, s.revision));
        }
        all.sort((a, b) -> {
            int p = Integer.compare(priority(a), priority(b));
            if (p != 0) return p;
            return Long.compare(b.revision, a.revision);
        });
        List<Row> top = all.size() > MAX_ROWS ? new ArrayList<>(all.subList(0, MAX_ROWS)) : all;
        return new DashboardState(true, working, waiting, transportLabel != null ? transportLabel : "", nowMs,
                Collections.unmodifiableList(top));
    }

    static int priority(Row row) {
        if ("awaiting_review".equals(row.status)) return 0;
        if (row.running) return 1;
        if ("failed".equals(row.status) || "blocked".equals(row.status)) return 2;
        if ("completed".equals(row.status)) return 3;
        return 4;
    }

    static void save(Context context, DashboardState state) {
        if (context == null || state == null) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("online", state.online);
            obj.put("working", state.workingCount);
            obj.put("waiting", state.waitingCount);
            obj.put("transport", state.transportLabel);
            obj.put("updatedAt", state.updatedAtMs);
            JSONArray arr = new JSONArray();
            for (Row row : state.rows) {
                JSONObject item = new JSONObject();
                item.put("id", row.sessionId);
                item.put("actor", row.actorName);
                item.put("title", row.title);
                item.put("running", row.running);
                item.put("status", row.status);
                item.put("revision", row.revision);
                arr.put(item);
            }
            obj.put("rows", arr);
            prefs(context).edit().putString(KEY_STATE, obj.toString()).apply();
        } catch (JSONException ignored) { }
    }

    static void markOffline(Context context) {
        DashboardState prior = load(context);
        if (prior == null) return;
        save(context, new DashboardState(
                false, prior.workingCount, prior.waitingCount, prior.transportLabel,
                prior.updatedAtMs, prior.rows));
    }

    static DashboardState load(Context context) {
        if (context == null) return null;
        String raw = prefs(context).getString(KEY_STATE, null);
        if (raw == null || raw.isEmpty()) return null;
        try {
            JSONObject obj = new JSONObject(raw);
            boolean online = obj.optBoolean("online", false);
            int working = obj.optInt("working", 0);
            int waiting = obj.optInt("waiting", 0);
            String transport = obj.optString("transport", "");
            long updatedAt = obj.optLong("updatedAt", 0L);
            JSONArray arr = obj.optJSONArray("rows");
            List<Row> rows = new ArrayList<>();
            if (arr != null) {
                for (int i = 0; i < arr.length() && i < MAX_ROWS; i++) {
                    JSONObject item = arr.optJSONObject(i);
                    if (item == null) continue;
                    String id = item.optString("id", "");
                    if (id.isEmpty()) continue;
                    rows.add(new Row(
                            id,
                            item.optString("actor", "Agent"),
                            item.optString("title", "Conversation"),
                            item.optBoolean("running", false),
                            item.optString("status", "idle"),
                            item.optLong("revision", 0L)));
                }
            }
            return new DashboardState(online, working, waiting, transport, updatedAt,
                    Collections.unmodifiableList(rows));
        } catch (JSONException e) {
            return null;
        }
    }

    static void clear(Context context) {
        if (context == null) return;
        prefs(context).edit().clear().apply();
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }
}
