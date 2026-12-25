package com.traycer.app;

import android.content.Intent;
import android.net.Uri;

/**
 * An "Open in Traycer" link that Android hands the activity a second time.
 *
 * <p>Android rebuilds an activity it destroyed, and one reopened from Recents,
 * with the intent that first started it. A link in that intent was opened then:
 * opening it again would take the person away from where they left off. A new
 * press reaches the activity through {@code onNewIntent} instead.
 */
final class ReplayedChatLink {
    private ReplayedChatLink() {}

    /** @param restored whether the activity is being rebuilt from saved state. */
    static boolean isIn(Intent intent, boolean restored) {
        Uri link = intent.getData();
        if (link == null || !"open".equals(link.getHost())) return false;
        return restored
            || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
    }
}
