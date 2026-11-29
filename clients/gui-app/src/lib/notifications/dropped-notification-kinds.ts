import {
  isBotConversationAttention,
  isBotThreadVerdictNotification,
  type HostNotificationKind,
  type HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";
import { notificationCountsTowardUnread } from "@/lib/notifications/notification-count-gate";

/**
 * The read policy (a row no surface shows or counts) and the live-display
 * gate (a row that may toast and chime as it arrives) are the protocol's,
 * shared with the host and the server. A cloud row passes its `entryId`; a
 * host row passes `null`.
 */
export {
  isRetiredHostNotification as isDroppedNotification,
  isAnnouncedHostNotification as isLiveAnnouncedNotification,
} from "@traycer/protocol/host/notifications/contracts";

interface FeedSummaryEntry {
  readonly kind: HostNotificationKind;
  readonly severity: HostNotificationSeverity;
  readonly readAt: number | null;
  readonly payload: unknown;
}

interface SummaryContribution {
  readonly unread: number;
  readonly attention: number;
}

const NO_CONTRIBUTION: SummaryContribution = { unread: 0, attention: 0 };

/** What a held row adds to a feed summary as the host and the server compute
 * it: the summaries' own predicates. */
export function feedSummaryContribution(
  entry: FeedSummaryEntry,
): SummaryContribution {
  if (entry.readAt !== null) return NO_CONTRIBUTION;
  const attention =
    entry.severity === "needs_action" ||
    entry.severity === "failure" ||
    isBotThreadVerdictNotification(entry) ||
    isBotConversationAttention(entry);
  return { unread: 1, attention: attention ? 1 : 0 };
}

/** What a held row adds to the counts this client shows: its feed-summary
 * contribution, when the count gate admits it. */
export function notificationSummaryContribution(
  entry: FeedSummaryEntry,
): SummaryContribution {
  if (
    !notificationCountsTowardUnread({
      plane: "feed",
      kind: entry.kind,
      severity: entry.severity,
    })
  ) {
    return NO_CONTRIBUTION;
  }
  return feedSummaryContribution(entry);
}
