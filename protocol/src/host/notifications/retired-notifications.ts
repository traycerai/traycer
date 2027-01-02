import {
  RETIRED_HOST_NOTIFICATION_KINDS,
  type HostNotificationKind,
} from "@traycer/protocol/host/notifications/host-notifications";
import {
  HOST_OPERATION_TASK_UPDATED,
  HOST_OPERATION_WORKTREE_AUTO_CLEANUP,
  HOST_OPERATION_WORKTREE_DELETION,
} from "@traycer/protocol/host/notifications/payloads";

/**
 * The one read and announce policy every notification surface applies: the
 * clients' center and live display, the host's local store and relay, and the
 * server's feed, badge and push. A rule here is never restated elsewhere.
 */

const RETIRED_KINDS: ReadonlySet<string> = new Set(
  RETIRED_HOST_NOTIFICATION_KINDS,
);

/**
 * The `host.operation.finished` operations no agent produces: a session
 * import, a worktree deletion or automatic cleanup, a provider-pack update.
 * Their results stay where the operation shows them. The kind itself still
 * carries agent rows (a parked delivery, a chat fork, a bot's answer), so a
 * row is retired by its payload's `operation`, never by its kind. Every
 * payload these producers wrote carried its `operation`. The one for an updated
 * task is written today, for 1.5.x alone, which has its own list.
 */
export const RETIRED_HOST_OPERATIONS: readonly string[] = [
  HOST_OPERATION_WORKTREE_DELETION,
  HOST_OPERATION_WORKTREE_AUTO_CLEANUP,
  "session.import.outputs",
  "provider.pack.update_available",
  "provider.pack.security_floor",
  "provider.pack.pin_lifecycle",
  HOST_OPERATION_TASK_UPDATED,
];

const RETIRED_OPERATIONS: ReadonlySet<string> = new Set(
  RETIRED_HOST_OPERATIONS,
);

/**
 * Kinds every surface holds and shows without announcing: no toast, no chime,
 * no phone alert. Role and access changes, a computer claimed from a team,
 * resolved and deleted comment threads, a team's review decisions on a
 * person's agent messages and the count of messages waiting for a team's
 * review are records for the center:
 * that count is a new entry on every change, down as well as up. An
 * invitation, a mention in a comment and a reply announce, each under its
 * severity's switch.
 */
export const SILENT_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  "team.role.changed",
  "access.readonly.retired",
  "collab.role.changed",
  "collab.revoked",
  "collab.thread.resolved",
  "collab.thread.deleted",
  "a2a.review.decided",
  "a2a.review.pending",
  "team.computer.claimed",
  "environment.join.requested",
  "environment.join.answered",
];

const SILENT_KINDS: ReadonlySet<string> = new Set(
  SILENT_HOST_NOTIFICATION_KINDS,
);

/**
 * The cloud entry ids the server's sandbox notices were pushed under,
 * `sandbox-<kind>:<sandboxId>:<stage>` whatever the row's kind. Host rows
 * have no such id.
 */
const RETIRED_CLOUD_ENTRY_ID_PREFIX = "sandbox-";

function isRetiredHostOperation(payload: unknown): boolean {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "operation" in payload &&
    typeof payload.operation === "string" &&
    RETIRED_OPERATIONS.has(payload.operation)
  );
}

/**
 * Whether a row is one no surface shows or counts any more. `kind` is the
 * stored kind (an unknown one is not retired), `payload` the parsed payload,
 * and `cloudEntryId` the row's cloud feed entry id, or null for a host row.
 */
export function isRetiredHostNotification(
  entry: { readonly kind: string; readonly payload: unknown },
  cloudEntryId: string | null,
): boolean {
  return (
    RETIRED_KINDS.has(entry.kind) ||
    (entry.kind === "host.operation.finished" &&
      isRetiredHostOperation(entry.payload)) ||
    (cloudEntryId?.startsWith(RETIRED_CLOUD_ENTRY_ID_PREFIX) ?? false)
  );
}

/**
 * Whether a row may announce itself as it arrives: a toast and a chime on a
 * client, an alert on a phone. Not retired, and not a silent kind.
 */
export function isAnnouncedHostNotification(
  entry: { readonly kind: string; readonly payload: unknown },
  cloudEntryId: string | null,
): boolean {
  return (
    !isRetiredHostNotification(entry, cloudEntryId) &&
    !SILENT_KINDS.has(entry.kind)
  );
}
