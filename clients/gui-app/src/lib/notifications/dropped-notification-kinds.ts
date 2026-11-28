import {
  isBotConversationAttention,
  isBotThreadVerdictNotification,
  RETIRED_HOST_NOTIFICATION_KINDS,
  type HostNotificationKind,
} from "@traycer/protocol/host/notifications/contracts";
import {
  BOT_CONVERSATION_NOTIFICATION_PAYLOAD_KIND,
  HOST_OPERATION_BOT_REPLY,
  HOST_OPERATION_BOT_THREAD_VERDICT,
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
 * chime. The read policy above, and then the kinds and bot rows the center
 * shows without announcing. The gate both live-display lanes pass through.
 */
export function isLiveAnnouncedNotification(
  entry: { readonly kind: HostNotificationKind; readonly payload: unknown },
  cloudEntryId: string | null,
): boolean {
  return (
    !isDroppedNotification(entry, cloudEntryId) &&
    !NO_LIVE_ANNOUNCE_NOTIFICATION_KINDS.has(entry.kind) &&
    !isBotNotification(entry)
  );
}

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
