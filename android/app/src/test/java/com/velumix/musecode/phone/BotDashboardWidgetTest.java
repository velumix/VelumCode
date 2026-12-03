package com.velumix.musecode.phone;

import android.content.Context;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.RemoteViews;
import android.widget.TextView;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

import java.util.Arrays;
import java.util.List;

import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class BotDashboardWidgetTest {

    @Test public void prioritizesApprovalsThenWorkingThenFailedAndCapsAtThreeRows() {
        List<BotNotificationTracker.SessionSnapshot> sessions = Arrays.asList(
                new BotNotificationTracker.SessionSnapshot("s-idle", "Old chat", "Velum", false, "idle", 1),
                new BotNotificationTracker.SessionSnapshot("s-done", "Finished build", "Claude", false, "completed", 12),
                new BotNotificationTracker.SessionSnapshot("s-work", "Refactoring API", "Neon", true, "running", 9),
                new BotNotificationTracker.SessionSnapshot("s-fail", "Broken test", "Bonsai", false, "failed", 8),
                new BotNotificationTracker.SessionSnapshot("s-wait", "Deploy approval", "Claudia", true, "awaiting_review", 4)
        );

        BotWidgetStore.DashboardState state = BotWidgetStore.buildFromSessions(sessions, "Tailscale", 1_700_000_000_000L);
        assertTrue(state.online);
        assertEquals(1, state.workingCount);
        assertEquals(1, state.waitingCount);
        assertEquals(3, state.rows.size());
        assertEquals("s-wait", state.rows.get(0).sessionId);
        assertEquals("s-work", state.rows.get(1).sessionId);
        assertEquals("s-fail", state.rows.get(2).sessionId);
    }

    @Test public void persistsOfflineAndClearsPrivatelyOnRevocation() {
        Context ctx = RuntimeEnvironment.getApplication();
        BotWidgetStore.clear(ctx);
        assertNull(BotWidgetStore.load(ctx));

        BotWidgetStore.DashboardState initial = BotWidgetStore.buildFromSessions(
                Arrays.asList(new BotNotificationTracker.SessionSnapshot("s1", "Private task", "Neon", true, "running", 3)),
                "Local Wi-Fi",
                1_700_000_000_000L);
        BotWidgetStore.save(ctx, initial);

        BotWidgetStore.DashboardState loaded = BotWidgetStore.load(ctx);
        assertNotNull(loaded);
        assertTrue(loaded.online);
        assertEquals(1, loaded.workingCount);
        assertEquals("Neon", loaded.rows.get(0).actorName);
        assertEquals("Private task", loaded.rows.get(0).title);

        BotWidgetStore.markOffline(ctx);
        BotWidgetStore.DashboardState offline = BotWidgetStore.load(ctx);
        assertNotNull(offline);
        assertFalse(offline.online);
        assertEquals(1, offline.rows.size());

        BotWidgetStore.clear(ctx);
        assertNull(BotWidgetStore.load(ctx));
    }

    @Test public void rendersRemoteViewsForUnpairedAndActiveDashboardStates() {
        Context ctx = RuntimeEnvironment.getApplication();
        FrameLayout parent = new FrameLayout(ctx);

        RemoteViews emptyViews = BotDashboardWidgetProvider.buildRemoteViews(ctx, null);
        View emptyRoot = emptyViews.apply(ctx, parent);
        assertEquals(View.VISIBLE, emptyRoot.findViewById(R.id.widget_empty).getVisibility());
        assertEquals(View.GONE, emptyRoot.findViewById(R.id.widget_rows).getVisibility());

        BotWidgetStore.DashboardState active = BotWidgetStore.buildFromSessions(
                Arrays.asList(
                        new BotNotificationTracker.SessionSnapshot("s1", "Run tests", "Neon", true, "awaiting_review", 7),
                        new BotNotificationTracker.SessionSnapshot("s2", "Build APK", "Claudia", true, "running", 5)
                ),
                "Tailscale",
                1_700_000_000_000L);
        RemoteViews activeViews = BotDashboardWidgetProvider.buildRemoteViews(ctx, active);
        View activeRoot = activeViews.apply(ctx, parent);
        assertEquals(View.GONE, activeRoot.findViewById(R.id.widget_empty).getVisibility());
        assertEquals(View.VISIBLE, activeRoot.findViewById(R.id.widget_rows).getVisibility());
        assertEquals(View.VISIBLE, activeRoot.findViewById(R.id.widget_row_0).getVisibility());
        assertEquals(View.VISIBLE, activeRoot.findViewById(R.id.widget_row_1).getVisibility());
        assertEquals(View.GONE, activeRoot.findViewById(R.id.widget_row_2).getVisibility());
        assertEquals("Neon", ((TextView) activeRoot.findViewById(R.id.widget_actor_0)).getText().toString());
        assertEquals("Approval", ((TextView) activeRoot.findViewById(R.id.widget_state_0)).getText().toString());
        assertEquals("Claudia", ((TextView) activeRoot.findViewById(R.id.widget_actor_1)).getText().toString());
        assertEquals("Working", ((TextView) activeRoot.findViewById(R.id.widget_state_1)).getText().toString());
    }
}
