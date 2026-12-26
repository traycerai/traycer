package com.traycer.app;

import android.content.Intent;
import android.net.Uri;

/**
 * An app link that Android hands the activity a second time.
 *
 * <p>Android rebuilds an activity it destroyed, and one reopened from Recents,
 * with the intent that first started it. A link in that intent was opened then:
 * opening it again would take the person away from where they left off. A new
 * press reaches the activity through {@code onNewIntent} instead.
 *
 * <p>{@code connect} links stay on {@code restored} launches so a signed-out
 * browser sign-in that recreates the activity does not drop the ticket before
 * the signed-in app takes it; once taken, the web layer deduplicates restores.
 */
final class ReplayedChatLink {
    private ReplayedChatLink() {}

    /** @param restored whether the activity is being rebuilt from saved state. */
    static boolean isIn(Intent intent, boolean restored) {
        Uri link = intent.getData();
        if (link == null) return false;
        String host = link.getHost();
        boolean fromHistory =
            (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        if ("open".equals(host) || "settings".equals(host)) {
            return restored || fromHistory;
        }
        if ("connect".equals(host)) {
            return fromHistory;
        }
        return false;
    }
}
