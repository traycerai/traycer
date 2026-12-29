package com.traycer.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.Intent;
import android.net.Uri;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 26)
public class ReplayedChatLinkTest {
    private static final String CHAT_LINK =
        "traycer://open/550e8400-e29b-41d4-a716-446655440000"
            + "/6ba7b810-9dad-41d1-80b4-00c04fd430c8/7c9e6679-7425-40de-944b-e07fc1f90ae7";
    private static final String SETTINGS_LINK = "traycer://settings/connectors/telegram";
    private static final String CONNECT_LINK =
        "traycer://connect/telegram/ticket_0123456789-abcdef";

    private static Intent view(String url) {
        return new Intent(Intent.ACTION_VIEW, Uri.parse(url));
    }

    @Test
    public void aFirstPressIsNotAReplay() {
        assertFalse(ReplayedChatLink.isIn(view(CHAT_LINK), false));
    }

    @Test
    public void theLinkOfARebuiltActivityIsAReplay() {
        assertTrue(ReplayedChatLink.isIn(view(CHAT_LINK), true));
    }

    @Test
    public void theLinkOfALaunchFromRecentsIsAReplay() {
        Intent intent = view(CHAT_LINK).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY);

        assertTrue(ReplayedChatLink.isIn(intent, false));
    }

    @Test
    public void aSettingsLinkReplaysOnRestoreAndFromRecents() {
        assertFalse(ReplayedChatLink.isIn(view(SETTINGS_LINK), false));
        assertTrue(ReplayedChatLink.isIn(view(SETTINGS_LINK), true));
        Intent fromHistory =
            view(SETTINGS_LINK).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY);
        assertTrue(ReplayedChatLink.isIn(fromHistory, false));
    }

    @Test
    public void aConnectTicketLinkSurvivesRestoreButNotLaunchFromRecents() {
        assertFalse(ReplayedChatLink.isIn(view(CONNECT_LINK), false));
        assertFalse(ReplayedChatLink.isIn(view(CONNECT_LINK), true));
        Intent fromHistory =
            view(CONNECT_LINK).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY);
        assertTrue(ReplayedChatLink.isIn(fromHistory, false));
    }

    @Test
    public void everyOtherIntentIsLeftAlone() {
        assertFalse(ReplayedChatLink.isIn(new Intent(Intent.ACTION_MAIN), true));
        assertFalse(ReplayedChatLink.isIn(view("traycer://auth/callback"), true));
        assertFalse(ReplayedChatLink.isIn(view("https://traycer.ai/link?code=ABCDE-FGHJK"), true));
    }
}
