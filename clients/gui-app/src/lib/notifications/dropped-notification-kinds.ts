import {
  isBotConversationAttention,
  isBotThreadVerdictNotification,
  RETIRED_HOST_NOTIFICATION_KINDS,
  type HostNotificationKind,
  type HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";
import {
  notificationCountsTowardUnread,
  type CountedNotificationSeverities,
} from "@/lib/notifications/notification-count-gate";
import {
  HOST_OPERATION_WORKTREE_AUTO_CLEANUP,
  HOST_OPERATION_WORKTREE_DELETION,
} from "@traycer/protocol/host/notifications/payloads";

/**
 * The notification center carries agent states and access-change notices.
 * Sandbox, environment and secret state is read on its own page. A host on
 * this protocol already leaves the retired kinds out; a row of them that an
 * older host or the cloud feed still holds is dropped wherever rows enter the
 * merged list.
 */
const DROPPED_NOTIFICATION_KINDS: ReadonlySet<HostNotificationKind> = new Set(
  RETIRED_HOST_NOTIFICATION_KINDS,
);

/**
 * Kinds the center holds and shows without announcing: no toast, no chime.
 * Role changes and retired read-only access stay readable here. The server's
 * push policy excludes the same kinds. These notices are written only by the
 * server.
 */
const NO_LIVE_ANNOUNCE_NOTIFICATION_KINDS: ReadonlySet<HostNotificationKind> =
  new Set(["team.role.changed", "access.readonly.retired"]);

/**
 * The `host.operation.finished` operations no agent produces: a session
 * import, a worktree deletion or automatic cleanup, a provider-pack update.
 * Their results stay where the operation shows them. The kind itself still
 * carries agent rows (a parked delivery, a chat fork, a bot's answer), so a
 * row is dropped by its payload's `operation`, never by its kind.
 */
const DROPPED_HOST_OPERATIONS: ReadonlySet<string> = new Set([
  HOST_OPERATION_WORKTREE_DELETION,
  HOST_OPERATION_WORKTREE_AUTO_CLEANUP,
  "session.import.outputs",
  "provider.pack.update_available",
  "provider.pack.security_floor",
  "provider.pack.pin_lifecycle",
]);

function isDroppedHostOperation(payload: unknown): boolean {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "operation" in payload &&
    typeof payload.operation === "string" &&
    DROPPED_HOST_OPERATIONS.has(payload.operation)
  );
}

/**
 * Whether a feed row is one the notification center no longer shows. A cloud
 * push entry for a sandbox is keyed `sandbox-<kind>:<sandboxId>:<stage>`
 * whatever its row kind, so its `entryId` drops it too; host rows have no
 * such key and pass `null`.
 *
 * The read policy, not the live-display gate — that is the narrower
 * {@link isLiveAnnouncedNotification}.
 */
export function isDroppedNotification(
  entry: { readonly kind: HostNotificationKind; readonly payload: unknown },
  cloudEntryId: string | null,
): boolean {
  return (
    DROPPED_NOTIFICATION_KINDS.has(entry.kind) ||
    (entry.kind === "host.operation.finished" &&
      isDroppedHostOperation(entry.payload)) ||
    (cloudEntryId?.startsWith("sandbox-") ?? false)
  );
}

/**
 * Whether a feed row may announce itself as it arrives — a native toast and a
 * chime. The read policy above, and then the kinds the center shows without
 * announcing. The gate both live-display lanes pass through.
 */
export function isLiveAnnouncedNotification(
  entry: { readonly kind: HostNotificationKind; readonly payload: unknown },
  cloudEntryId: string | null,
): boolean {
  return (
    !isDroppedNotification(entry, cloudEntryId) &&
    !NO_LIVE_ANNOUNCE_NOTIFICATION_KINDS.has(entry.kind)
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
