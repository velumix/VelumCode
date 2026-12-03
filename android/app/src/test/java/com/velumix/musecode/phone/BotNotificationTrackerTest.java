package com.velumix.musecode.phone;

import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.util.List;

import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class BotNotificationTrackerTest {

    @Test public void initialBaselineDoesNotSpamCompletedSessionsButFlagsPendingApprovalInBackground() throws Exception {
        String json = "{\"sessions\":["
                + "{\"id\":\"s-done\",\"title\":\"Old fix\",\"provider\":\"claude\",\"running\":false,\"status\":\"completed\",\"revision\":9},"
                + "{\"id\":\"s-wait\",\"title\":\"Deploy script\",\"bot\":{\"id\":\"b1\",\"name\":\"Neon\"},\"running\":true,\"status\":\"awaiting_review\",\"revision\":4}"
                + "]}";
        List<BotNotificationTracker.SessionSnapshot> sessions = BotNotificationTracker.parseSessions(json);
        assertEquals(2, sessions.size());
        assertEquals("Claude", sessions.get(0).actorName);
        assertEquals("Neon", sessions.get(1).actorName);

        BotNotificationTracker tracker = new BotNotificationTracker();
        BotNotificationTracker.Summary summary = tracker.update(sessions, false);
        assertEquals(0, summary.workingCount);
        assertEquals(1, summary.waitingCount);
        assertEquals(1, summary.events.size());
        assertEquals(BotNotificationTracker.EventKind.CHECK_INTERACTION, summary.events.get(0).kind);
        assertEquals("s-wait", summary.events.get(0).session.id);
    }

    @Test public void detectsTurnCompletionFailureAndApprovalClearTransitions() throws Exception {
        BotNotificationTracker tracker = new BotNotificationTracker();
        // Establish baseline with two running sessions (one awaiting review).
        tracker.update(BotNotificationTracker.parseSessions("{\"sessions\":["
                + "{\"id\":\"s1\",\"title\":\"Run tests\",\"bot\":{\"name\":\"Neon\"},\"running\":true,\"status\":\"awaiting_review\",\"revision\":3},"
                + "{\"id\":\"s2\",\"title\":\"Build release\",\"provider\":\"antigravity\",\"running\":true,\"status\":\"running\",\"revision\":5},"
                + "{\"id\":\"s3\",\"title\":\"Cancel me\",\"provider\":\"muse\",\"running\":true,\"status\":\"running\",\"revision\":2}"
                + "]}"), true);

        // Next update in background: s1 completes (clears approval + completed), s2 fails, s3 cancelled.
        BotNotificationTracker.Summary summary = tracker.update(BotNotificationTracker.parseSessions("{\"sessions\":["
                + "{\"id\":\"s1\",\"title\":\"Run tests\",\"bot\":{\"name\":\"Neon\"},\"running\":false,\"status\":\"completed\",\"revision\":4},"
                + "{\"id\":\"s2\",\"title\":\"Build release\",\"provider\":\"antigravity\",\"running\":false,\"status\":\"failed\",\"revision\":6},"
                + "{\"id\":\"s3\",\"title\":\"Cancel me\",\"provider\":\"muse\",\"running\":false,\"status\":\"cancelled\",\"revision\":3}"
                + "]}"), false);

        assertEquals(0, summary.workingCount);
        assertEquals(0, summary.waitingCount);
        assertEquals(3, summary.events.size());
        assertEquals(BotNotificationTracker.EventKind.CLEAR_APPROVAL, summary.events.get(0).kind);
        assertEquals(BotNotificationTracker.EventKind.TURN_COMPLETED, summary.events.get(1).kind);
        assertEquals("s1", summary.events.get(1).session.id);
        assertEquals(BotNotificationTracker.EventKind.TURN_FAILED, summary.events.get(2).kind);
        assertEquals("s2", summary.events.get(2).session.id);
    }

    @Test public void suppressesAlertsWhileAppIsInForeground() throws Exception {
        BotNotificationTracker tracker = new BotNotificationTracker();
        tracker.update(BotNotificationTracker.parseSessions("{\"sessions\":["
                + "{\"id\":\"s1\",\"title\":\"Task\",\"running\":true,\"status\":\"running\",\"revision\":1}"
                + "]}"), true);

        BotNotificationTracker.Summary summary = tracker.update(BotNotificationTracker.parseSessions("{\"sessions\":["
                + "{\"id\":\"s1\",\"title\":\"Task\",\"running\":false,\"status\":\"completed\",\"revision\":2}"
                + "]}"), true);
        assertTrue(summary.events.isEmpty());
    }

    @Test public void parsesPendingApprovalChoicesAndDeduplicatesByRevision() throws Exception {
        String replay = "{\"interactions\":{\"generation\":\"gen-9\",\"revision\":2,\"active\":true,\"requests\":["
                + "{\"id\":\"req-1\",\"revision\":2,\"kind\":\"approval\",\"title\":\"Run shell command\",\"tool\":\"bash\",\"details\":\"npm test\",\"status\":\"pending\",\"choices\":["
                + "{\"id\":\"allow_once\",\"label\":\"Allow once\",\"scope\":\"once\",\"decision\":\"allow\",\"accepts_feedback\":false},"
                + "{\"id\":\"deny_feedback\",\"label\":\"Deny with note\",\"scope\":\"once\",\"decision\":\"deny\",\"accepts_feedback\":true},"
                + "{\"id\":\"deny_once\",\"label\":\"Deny\",\"scope\":\"once\",\"decision\":\"deny\",\"accepts_feedback\":false}"
                + "]}]}}";

        BotNotificationTracker.PendingInteraction interaction = BotNotificationTracker.parsePendingInteraction(replay);
        assertNotNull(interaction);
        assertTrue(interaction.isApproval());
        assertTrue(interaction.hasQuickActions());
        assertEquals("gen-9", interaction.generation);
        assertEquals("req-1", interaction.requestId);
        assertEquals(2L, interaction.requestRevision);
        assertEquals("allow_once", interaction.allowChoiceId);
        assertEquals("Allow once", interaction.allowLabel);
        assertEquals("deny_once", interaction.denyChoiceId);
        assertEquals("Deny", interaction.denyLabel);
        assertEquals("Run shell command — npm test", BotNotificationTracker.formatInteractionBody(interaction, "Fallback"));

        BotNotificationTracker tracker = new BotNotificationTracker();
        assertTrue(tracker.shouldNotifyInteraction("s1", interaction));
        assertFalse(tracker.shouldNotifyInteraction("s1", interaction));

        String payload = BotNotificationTracker.buildRespondPayload("gen-9", "req-1", 2L, "allow_once");
        JSONObject parsed = new JSONObject(payload);
        assertEquals("gen-9", parsed.getString("generation"));
        assertEquals("req-1", parsed.getString("id"));
        assertEquals(2L, parsed.getLong("revision"));
        assertEquals("allow_once", parsed.getString("choice_id"));
        assertEquals(4, parsed.length());
    }

    @Test public void parsesDeviceControlFlagSafely() {
        assertTrue(BotNotificationTracker.parseDeviceControl("{\"device\":{\"id\":\"d1\",\"control\":true}}"));
        assertFalse(BotNotificationTracker.parseDeviceControl("{\"device\":{\"id\":\"d1\",\"control\":false}}"));
        assertFalse(BotNotificationTracker.parseDeviceControl("not json"));
    }

    @Test public void notificationIdsNeverCollideWithOngoingWatcherId() {
        int approvalId = BotNotificationTracker.approvalNotificationId("session-alpha");
        int turnId = BotNotificationTracker.turnNotificationId("session-alpha");
        assertNotEquals(BotNotificationTracker.ONGOING_NOTIFICATION_ID, approvalId);
        assertNotEquals(BotNotificationTracker.ONGOING_NOTIFICATION_ID, turnId);
        assertNotEquals(approvalId, turnId);
    }
}
