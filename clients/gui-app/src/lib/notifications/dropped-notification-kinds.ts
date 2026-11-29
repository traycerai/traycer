import {
  isBotConversationAttention,
  isBotThreadVerdictNotification,
  type HostNotificationKind,
} from "@traycer/protocol/host/notifications/contracts";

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

/** What a held row adds to a feed summary: the summaries' own predicates. */
export function notificationSummaryContribution(entry: {
  readonly kind: HostNotificationKind;
  readonly severity: string;
  readonly readAt: number | null;
  readonly payload: unknown;
}): { readonly unread: number; readonly attention: number } {
  if (entry.readAt !== null) return { unread: 0, attention: 0 };
  const attention =
    entry.severity === "needs_action" ||
    entry.severity === "failure" ||
    isBotThreadVerdictNotification(entry) ||
    isBotConversationAttention(entry);
  return { unread: 1, attention: attention ? 1 : 0 };
}
