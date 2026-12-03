package com.velumix.musecode.phone;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Pure-Java state tracker and JSON parser for desktop session notifications.
 * Detects transitions into awaiting_review (approvals/questions) and turn completion/failure
 * without spamming historical sessions or duplicate alerts across reconnects.
 */
final class BotNotificationTracker {
    static final int ONGOING_NOTIFICATION_ID = 1001;
    private static final int MAX_DEDUPE_KEYS = 256;

    static final class SessionSnapshot {
        final String id;
        final String title;
        final String actorName;
        final boolean running;
        final String status;
        final long revision;

        SessionSnapshot(String id, String title, String actorName, boolean running, String status, long revision) {
            this.id = id;
            this.title = title;
            this.actorName = actorName;
            this.running = running;
            this.status = status;
            this.revision = revision;
        }
    }

    static final class PendingInteraction {
        final String generation;
        final String requestId;
        final long requestRevision;
        final String kind;
        final String title;
        final String tool;
        final String details;
        final String allowChoiceId;
        final String allowLabel;
        final String denyChoiceId;
        final String denyLabel;

        PendingInteraction(
                String generation,
                String requestId,
                long requestRevision,
                String kind,
                String title,
                String tool,
                String details,
                String allowChoiceId,
                String allowLabel,
                String denyChoiceId,
                String denyLabel) {
            this.generation = generation;
            this.requestId = requestId;
            this.requestRevision = requestRevision;
            this.kind = kind;
            this.title = title;
            this.tool = tool;
            this.details = details;
            this.allowChoiceId = allowChoiceId;
            this.allowLabel = allowLabel;
            this.denyChoiceId = denyChoiceId;
            this.denyLabel = denyLabel;
        }

        boolean isApproval() {
            return "approval".equals(kind);
        }

        boolean hasQuickActions() {
            return isApproval() && allowChoiceId != null && denyChoiceId != null;
        }

        String dedupeKey(String sessionId) {
            return "interaction|" + sessionId + "|" + generation + "|" + requestId + "|" + requestRevision;
        }
    }

    enum EventKind {
        CHECK_INTERACTION,
        CLEAR_APPROVAL,
        TURN_COMPLETED,
        TURN_FAILED
    }

    static final class Event {
        final EventKind kind;
        final SessionSnapshot session;

        Event(EventKind kind, SessionSnapshot session) {
            this.kind = kind;
            this.session = session;
        }
    }

    static final class Summary {
        final int workingCount;
        final int waitingCount;
        final List<Event> events;

        Summary(int workingCount, int waitingCount, List<Event> events) {
            this.workingCount = workingCount;
            this.waitingCount = waitingCount;
            this.events = events;
        }
    }

    private final Map<String, SessionSnapshot> previous = new HashMap<>();
    private final LinkedHashSet<String> notifiedKeys = new LinkedHashSet<>();
    private boolean initialized;

    synchronized Summary update(List<SessionSnapshot> sessions, boolean foreground) {
        List<Event> events = new ArrayList<>();
        Set<String> seenIds = new HashSet<>();
        int working = 0;
        int waiting = 0;

        for (SessionSnapshot current : sessions) {
            seenIds.add(current.id);
            boolean isWaiting = "awaiting_review".equals(current.status);
            if (isWaiting) {
                waiting++;
            } else if (current.running) {
                working++;
            }

            SessionSnapshot prior = previous.get(current.id);
            boolean wasWaiting = prior != null && "awaiting_review".equals(prior.status);

            if (isWaiting) {
                boolean changed = !initialized || !wasWaiting || prior.revision != current.revision;
                if (changed && !foreground) {
                    events.add(new Event(EventKind.CHECK_INTERACTION, current));
                }
            } else if (wasWaiting) {
                events.add(new Event(EventKind.CLEAR_APPROVAL, current));
            }

            if (initialized && prior != null && prior.running && !current.running && !foreground) {
                if ("completed".equals(current.status)) {
                    String key = "turn|" + current.id + "|completed|" + current.revision;
                    if (markNotified(key)) {
                        events.add(new Event(EventKind.TURN_COMPLETED, current));
                    }
                } else if ("failed".equals(current.status) || "blocked".equals(current.status)) {
                    String key = "turn|" + current.id + "|" + current.status + "|" + current.revision;
                    if (markNotified(key)) {
                        events.add(new Event(EventKind.TURN_FAILED, current));
                    }
                }
            }
        }

        // Clear notifications for closed sessions that had been awaiting review.
        for (Map.Entry<String, SessionSnapshot> entry : previous.entrySet()) {
            if (!seenIds.contains(entry.getKey()) && "awaiting_review".equals(entry.getValue().status)) {
                events.add(new Event(EventKind.CLEAR_APPROVAL, entry.getValue()));
            }
        }

        previous.clear();
        for (SessionSnapshot current : sessions) {
            previous.put(current.id, current);
        }
        initialized = true;
        return new Summary(working, waiting, Collections.unmodifiableList(events));
    }

    synchronized boolean shouldNotifyInteraction(String sessionId, PendingInteraction interaction) {
        if (interaction == null) return false;
        return markNotified(interaction.dedupeKey(sessionId));
    }

    synchronized void reset() {
        previous.clear();
        notifiedKeys.clear();
        initialized = false;
    }

    private boolean markNotified(String key) {
        if (notifiedKeys.contains(key)) return false;
        notifiedKeys.add(key);
        while (notifiedKeys.size() > MAX_DEDUPE_KEYS) {
            String oldest = notifiedKeys.iterator().next();
            notifiedKeys.remove(oldest);
        }
        return true;
    }

    static List<SessionSnapshot> parseSessions(String jsonBody) throws JSONException {
        JSONObject root = new JSONObject(jsonBody);
        JSONArray array = root.optJSONArray("sessions");
        if (array == null) return Collections.emptyList();
        List<SessionSnapshot> list = new ArrayList<>(array.length());
        for (int i = 0; i < array.length(); i++) {
            JSONObject obj = array.optJSONObject(i);
            if (obj == null) continue;
            String id = obj.optString("id", "").trim();
            if (id.isEmpty()) continue;
            String title = cleanOneLine(obj.optString("title", "Conversation"), 80);
            if (title.isEmpty()) title = "Conversation";
            String actor = null;
            JSONObject bot = obj.optJSONObject("bot");
            if (bot != null) {
                String botName = cleanOneLine(bot.optString("name", ""), 40);
                if (!botName.isEmpty()) actor = botName;
            }
            if (actor == null) {
                actor = friendlyProvider(obj.optString("provider", ""));
            }
            boolean running = obj.optBoolean("running", false);
            String status = obj.optString("status", "idle").trim().toLowerCase(Locale.ROOT);
            long revision = obj.optLong("revision", 0L);
            list.add(new SessionSnapshot(id, title, actor, running, status, revision));
        }
        return list;
    }

    static PendingInteraction parsePendingInteraction(String replayJsonBody) throws JSONException {
        JSONObject root = new JSONObject(replayJsonBody);
        JSONObject interactions = root.optJSONObject("interactions");
        if (interactions == null || !interactions.optBoolean("active", false)) return null;
        String generation = interactions.optString("generation", "").trim();
        if (generation.isEmpty()) return null;
        JSONArray requests = interactions.optJSONArray("requests");
        if (requests == null) return null;
        for (int i = 0; i < requests.length(); i++) {
            JSONObject req = requests.optJSONObject(i);
            if (req == null) continue;
            String status = req.optString("status", "").trim().toLowerCase(Locale.ROOT);
            if (!"pending".equals(status)) continue;
            String reqId = req.optString("id", "").trim();
            if (reqId.isEmpty()) continue;
            long reqRevision = req.optLong("revision", 0L);
            String kind = req.optString("kind", "approval").trim().toLowerCase(Locale.ROOT);
            String title = cleanOneLine(req.optString("title", ""), 80);
            String tool = cleanOneLine(req.optString("tool", ""), 48);
            String details = cleanOneLine(req.optString("details", ""), 180);

            String allowId = null;
            String allowLabel = null;
            String denyId = null;
            String denyLabel = null;
            JSONArray choices = req.optJSONArray("choices");
            if (choices != null) {
                for (int c = 0; c < choices.length(); c++) {
                    JSONObject choice = choices.optJSONObject(c);
                    if (choice == null || choice.optBoolean("accepts_feedback", false)) continue;
                    String cid = choice.optString("id", "").trim();
                    String decision = choice.optString("decision", "").trim().toLowerCase(Locale.ROOT);
                    String label = cleanOneLine(choice.optString("label", ""), 24);
                    if (cid.isEmpty()) continue;
                    if ("allow".equals(decision) && allowId == null) {
                        allowId = cid;
                        allowLabel = label.isEmpty() ? "Allow" : label;
                    } else if ("deny".equals(decision) && denyId == null) {
                        denyId = cid;
                        denyLabel = label.isEmpty() ? "Deny" : label;
                    }
                }
            }
            return new PendingInteraction(
                    generation, reqId, reqRevision, kind, title, tool, details,
                    allowId, allowLabel, denyId, denyLabel);
        }
        return null;
    }

    static boolean parseDeviceControl(String meJsonBody) {
        try {
            JSONObject root = new JSONObject(meJsonBody);
            JSONObject device = root.optJSONObject("device");
            return device != null && device.optBoolean("control", false);
        } catch (JSONException e) {
            return false;
        }
    }

    static String buildRespondPayload(String generation, String requestId, long revision, String choiceId) throws JSONException {
        JSONObject obj = new JSONObject();
        obj.put("generation", generation);
        obj.put("id", requestId);
        obj.put("revision", revision);
        obj.put("choice_id", choiceId);
        return obj.toString();
    }

    static String formatInteractionBody(PendingInteraction interaction, String fallbackTitle) {
        if (interaction == null) return fallbackTitle;
        String head = !interaction.title.isEmpty() ? interaction.title : interaction.tool;
        if (head.isEmpty()) head = fallbackTitle;
        if (!interaction.details.isEmpty() && !interaction.details.equals(head)) {
            return head + " — " + interaction.details;
        }
        return head;
    }

    static int approvalNotificationId(String sessionId) {
        return 2000 + (Math.abs(sessionId.hashCode()) % 40000);
    }

    static int turnNotificationId(String sessionId) {
        return 45000 + (Math.abs(sessionId.hashCode()) % 40000);
    }

    private static String friendlyProvider(String provider) {
        String key = provider == null ? "" : provider.trim().toLowerCase(Locale.ROOT);
        switch (key) {
            case "claude": return "Claude";
            case "codex": return "Codex";
            case "gemini": return "Gemini";
            case "antigravity": return "Antigravity";
            case "bonsai": return "Bonsai";
            case "opencode": return "OpenCode";
            case "muse": return "Velum";
            default: return "Agent";
        }
    }

    private static String cleanOneLine(String text, int maxLen) {
        if (text == null) return "";
        String collapsed = text.replace('\r', ' ').replace('\n', ' ').replace('\t', ' ').trim();
        while (collapsed.contains("  ")) {
            collapsed = collapsed.replace("  ", " ");
        }
        if (collapsed.length() <= maxLen) return collapsed;
        return collapsed.substring(0, Math.max(1, maxLen - 1)).trim() + "…";
    }
}
