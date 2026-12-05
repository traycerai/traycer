import {
  isAnnouncedHostNotification,
  isBotConversationAttention,
  isBotThreadVerdictNotification,
  type HostNotificationKind,
  type HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";
import {
  BOT_CONVERSATION_NOTIFICATION_PAYLOAD_KIND,
  HOST_OPERATION_BOT_REPLY,
  HOST_OPERATION_BOT_THREAD_VERDICT,
} from "@traycer/protocol/host/notifications/payloads";
import {
  notificationCountsTowardUnread,
  type CountedNotificationSeverities,
} from "@/lib/notifications/notification-count-gate";

/**
 * The read policy (a row no surface shows or counts) is the protocol's,
 * shared with the host and the server. A cloud row passes its `entryId`; a
 * host row passes `null`.
 */
export { isRetiredHostNotification as isDroppedNotification } from "@traycer/protocol/host/notifications/contracts";

const BOT_OPERATIONS: ReadonlySet<string> = new Set([
  HOST_OPERATION_BOT_THREAD_VERDICT,
  HOST_OPERATION_BOT_REPLY,
]);

/**
 * Whether a row is a bot's: its answer, a reply in its thread, or a row of its
 * conversation. The app opens no bot, so such a row is listed and can be read
 * and acknowledged, but it never announces itself and never counts as unread
 * or as needing attention.
 */
export function isBotNotification(entry: {
  readonly kind: HostNotificationKind;
  readonly payload: unknown;
}): boolean {
  const payload = entry.payload;
  if (
    entry.kind !== "host.operation.finished" ||
    typeof payload !== "object" ||
    payload === null
  ) {
    return false;
  }
  return (
    ("operation" in payload &&
      typeof payload.operation === "string" &&
      BOT_OPERATIONS.has(payload.operation)) ||
    ("kind" in payload &&
      payload.kind === BOT_CONVERSATION_NOTIFICATION_PAYLOAD_KIND)
  );
}

/**
 * Whether a feed row may announce itself as it arrives — a native toast and a
 * chime: the protocol's live-display gate, and then not a bot's row. The gate
 * both live-display lanes pass through.
 */
export function isLiveAnnouncedNotification(
  entry: { readonly kind: HostNotificationKind; readonly payload: unknown },
  cloudEntryId: string | null,
): boolean {
  return (
    isAnnouncedHostNotification(entry, cloudEntryId) &&
    !isBotNotification(entry)
  );
}

/** What a held row adds to a feed summary: the summaries' own predicates,
 * behind the one count gate (`notificationCountsTowardUnread`), among the
 * kinds `counted` admits. */
export function notificationSummaryContribution(
  entry: {
    readonly kind: HostNotificationKind;
    readonly severity: HostNotificationSeverity;
    readonly readAt: number | null;
    readonly payload: unknown;
  },
  counted: CountedNotificationSeverities,
): { readonly unread: number; readonly attention: number } {
  if (entry.readAt !== null) return { unread: 0, attention: 0 };
  if (
    !notificationCountsTowardUnread(
      { plane: "feed", kind: entry.kind, severity: entry.severity },
      counted,
    )
  ) {
    return { unread: 0, attention: 0 };
  }
  const attention =
    entry.severity === "needs_action" ||
    entry.severity === "failure" ||
    isBotThreadVerdictNotification(entry) ||
    isBotConversationAttention(entry);
  return { unread: 1, attention: attention ? 1 : 0 };
}
