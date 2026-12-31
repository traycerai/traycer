/**
 * The status lane's `ControlEvent` in the `@1` control replica's vocabulary.
 *
 * Both wires share one replica for migration, access loss, transport status,
 * freshness and write policy. Translate their events at the boundary.
 *
 * ## `permission-changed`: the seam widened the role, so this narrows it back
 *
 * Adapters can use different role vocabularies, so `ControlEvent` carries
 * `string | null`. Resolve with `grantedRole` to map unknown roles to `null`
 * (unattributed, distinct from access loss).
 *
 * The replica drops `canWrite` and recomputes it from the role. Unknown roles
 * must stay unwritable to match the adapter’s fail-closed decision.
 *
 * ## `aggregate-dirty`: one boolean, and the per-room map is EMPTY by design
 *
 * Only an atomic snapshot establishes dirtiness on `@1` because deltas cannot
 * prove every room was seen. The lane supplies a complete root-or-any-room
 * answer with no room detail. `selectHostDirtyState` combines the root flag
 * with an empty room map, preserving that aggregate.
 *
 * The adapter emits nothing for `dirty: null`. Until a snapshot establishes
 * dirtiness, silence means unknown and must never imply clean.
 */
import { grantedRole } from "@traycer/protocol/common/permission-role";
import type { EpicCloudSyncStatus } from "@traycer/protocol/host/epic/subscribe";
import type {
  ControlEvent,
  MigrationStatus,
} from "@traycer-clients/shared/replica-runtime";
import type {
  EpicControlEvent,
  EpicMigrationEvent,
} from "./epic-runtime-events";

/**
 * The wire's cloud-sync status, or the honest fallback.
 *
 * `"disconnected"` rather than `"connected"` for an unrecognised value: the
 * status feeds a freshness claim, and a default that reads as connected is the
 * false-clean direction this whole plane exists to forbid.
 */
function narrowCloudSyncStatus(status: string): EpicCloudSyncStatus {
  if (status === "connected" || status === "reconnecting") return status;
  return "disconnected";
}

/**
 * The seam's migration lifecycle in the `@1` line's words.
 *
 * Map lifecycle `status` to `phase`. During progress, map `stage` to `step`
 * (`prepare`, `upload` or `finalize`).
 *
 * There is no `completed` member on either side: a finished migration is an
 * authority-epoch change, which reaches the runtime as a replacement rather
 * than as an event on this lane.
 */
function migrationEventOf(migration: MigrationStatus): EpicMigrationEvent {
  switch (migration.status) {
    case "started":
      return { phase: "started" };
    case "progress":
      return {
        phase: "progress",
        step: migration.stage,
        chunksDone: migration.chunksDone,
        chunksTotal: migration.chunksTotal,
        ...(migration.waitingFor && { waitingFor: migration.waitingFor }),
      };
    case "failed":
      return { phase: "failed", reason: migration.reason };
    case "not-allowed":
      return { phase: "not-allowed" };
  }
}

/**
 * Translate one lane control event. Total: every arm of `ControlEvent` maps,
 * so a member added to the seam is a compile error here rather than an event
 * the lane arm silently drops.
 */
export function legacyControlEventOf(event: ControlEvent): EpicControlEvent {
  switch (event.kind) {
    case "permission-changed":
      return {
        kind: "permission-changed",
        role: grantedRole(event.role),
      };
    case "control-snapshot-complete":
      // This role gates writes for the cycle. Resolve unknown roles to
      // unwritable `null` just as for `permission-changed`.
      return {
        kind: "control-snapshot",
        role: grantedRole(event.role),
      };
    case "cloud-sync-status":
      return {
        kind: "cloud-sync-status",
        status: narrowCloudSyncStatus(event.status),
        // The legs are the adapter's reading of its own wire and are passed
        // through untouched: the status lane carries the `@1.6` keys and
        // reports `peerSpeaksDurabilityLegs: true`, so an omitted key reaches
        // the replica as the wire's stated UNKNOWN. A wire with no legs at
        // all reports `NO_CLOUD_SYNC_DURABILITY`, which every selector reads
        // as unknown too - never as reassurance.
        durability: event.durability,
      };
    case "aggregate-dirty":
      return { kind: "dirty-snapshot", rootDirty: event.dirty };
    case "epic-deleted":
      return {
        kind: "epic-deleted",
        attribution: {
          deletedByDisplayName: event.deletedByDisplayName,
          deletedByTraycerUserId: event.deletedByTraycerUserId,
        },
      };
    case "migration":
      return {
        kind: "migration",
        migration: migrationEventOf(event.migration),
      };
    case "chat-migration-snapshot":
      return {
        kind: "chat-migration",
        change: { kind: "snapshot", generation: event.generation },
      };
    case "chat-migration-result":
      return {
        kind: "chat-migration",
        change: { kind: "result", frame: event.frame },
      };
  }
}
