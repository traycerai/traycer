import type {
  ArtifactPlacing,
  ArtifactSeedCoverage,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EpicCloudSyncStatus,
  EpicMigrationPhase,
} from "@traycer/protocol/host/epic/subscribe";
import type {
  EpicCloudSyncDurability,
  EpicDeletedAttribution,
} from "@traycer-clients/shared/epic/epic-status";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { DocSeedMode } from "@traycer-clients/shared/replica-runtime";
import type { ChatMigrationChange } from "./chat-migration-slice";
import type { EpicArtifactRoomAvailability } from "../types";

// ─── Artifact-body doc plane ──────────────────────────────────────────────

/**
 * One artifact room's inbound events, addressed by `artifactRoomId`.
 *
 * Doc class proper: payloads are opaque encoded bytes, and the live `Y.Doc`
 * behind them is materialised only under a lease. Tiptap/y-prosemirror binds
 * `Y.Doc` / `XmlFragment` / `Awareness` by reference, synchronously, so a room
 * with a bound editor stays on the main thread and the lease is that boundary.
 */
export type EpicRoomEvent =
  /**
   * A whole body, with the arm's own account of what it is.
   *
   * The adapter states the seed mode and document identity for replacement
   * decisions. `@1` supports no offers or identity, so it supplies `full`
   * and `null`. Preserve a missing watermark as `null` instead of inventing
   * an empty vector.
   */
  | {
      readonly kind: "room-snapshot";
      readonly readOnly?: true;
      readonly artifactRoomId: string;
      readonly update: Uint8Array;
      readonly hostStateVectorBase64: string | null;
      readonly seed: DocSeedMode;
      readonly seedCoverage?: ArtifactSeedCoverage;
      /**
       * The chain position the seeded copy derives from. Absent on an arm or
       * a server that states none; never invented.
       */
      readonly publishedSeq?: number;
      /** The document stream's minor when it served this seed, when known. */
      readonly servedMinor?: number;
      readonly docGuid: string | null;
    }
  | {
      readonly kind: "room-update";
      readonly artifactRoomId: string;
      readonly update: Uint8Array;
      /**
       * The host-side room state AFTER applying {@link update}, or `null` on an
       * arm that does not state one.
       *
       * `@1` supplies the vector on each update. The body lane reports
       * coverage separately. An empty string would claim the host has
       * nothing and could mark a synced body dirty again.
       */
      readonly hostStateVectorBase64: string | null;
      /**
       * The doc identity these bytes describe, or `null` on an arm that states
       * none.
       *
       * Forward the GUID so the replica can drop delayed updates after a
       * reseed. Applying one would irreversibly merge unrelated Yjs
       * histories. `@1` supplies null on both snapshots and updates, so it
       * cannot establish a change of identity.
       */
      readonly docGuid: string | null;
      /**
       * The chain position the server's copy derives from after this update.
       * Absent on an arm or a server that states none.
       */
      readonly publishedSeq?: number;
    }
  /**
   * How much of what THIS client pushed the authority now holds.
   *
   * The body lane needs separate coverage to clear local divergence after a
   * push. `@1` supplies coverage on each update.
   */
  | {
      readonly kind: "room-coverage";
      readonly artifactRoomId: string;
      readonly coverageStateVectorBase64: string;
      /**
       * The doc identity this coverage answers for, or `null` on an arm that
       * states none.
       *
       * Same fence as `room-update`'s, for a different loss: coverage retires
       * a body's dirty watermark, so one accepted from a superseded generation
       * marks the CURRENT document's unsent edits as durable when the host has
       * never seen them. The bytes are then dropped from the divergence
       * accounting while existing nowhere but this tab.
       */
      readonly docGuid: string | null;
      /**
       * The chain position of the revision the acknowledged updates landed
       * in. Absent on an arm or a server that states none.
       */
      readonly publishedSeq?: number;
    }
  | {
      readonly kind: "room-awareness";
      readonly artifactRoomId: string;
      readonly frame: Uint8Array;
    }
  /** The host refused a placing: this room starts over on a fresh copy. */
  | {
      readonly kind: "room-placed-refused";
      readonly artifactRoomId: string;
      readonly docGuid: string;
      readonly placedId: string;
    }
  /**
   * A room's availability transition, as ONE tri-state value.
   *
   * Preserve the three states `epic.subscribe@1` reports on first
   * observation and each transition. Splitting them into lane events would
   * require an authority epoch and GUID this protocol never supplies.
   */
  | {
      readonly kind: "room-availability";
      readonly artifactRoomId: string;
      readonly availability: EpicArtifactRoomAvailability;
      readonly retryingNamedBody?: true;
    }
  /**
   * Where a body stands against the host's cloud (`artifact.subscribe@1.1`
   * only - `@1` never emits it).
   *
   * Beside availability rather than inside it: a `"syncing"` body is served
   * and editable, and the tile keeps its editor mounted under a non-blocking
   * affordance. Folding it into `"retrying"` would unmount the editor over a
   * document the host already holds. A pool replica can receive `"syncing"`
   * before the seed and keeps that state until the host restates it after the
   * seed or the replica invalidates the body. Other replicas clear it on reseed.
   */
  | {
      readonly kind: "room-body-sync";
      readonly artifactRoomId: string;
      readonly state: "syncing" | "synced";
    }
  | {
      readonly kind: "room-body-attachment";
      readonly artifactRoomId: string;
      readonly state: "pending" | "reset" | "live" | "released";
      readonly heldRetry?: string;
    }
  | {
      readonly kind: "room-reconnected";
      readonly artifactRoomId: string;
    };

// ─── Control plane ────────────────────────────────────────────────────────

/**
 * Migration phases as the `@1` line reports them.
 *
 * Deliberately NOT the shared `MigrationPhase`: that one's `completed` arm
 * carries the `authorityEpoch` both lanes resume from, and `@1` has no epoch to
 * carry. On this line a migration completes by the snapshot simply landing,
 * which is why `"idle"` is what the snapshot handler returns the slice to
 * rather than a frame of its own.
 */
export type EpicMigrationEvent =
  | { readonly phase: "started" }
  | {
      readonly phase: "progress";
      readonly step: EpicMigrationPhase;
      readonly chunksDone: number;
      readonly chunksTotal: number;
      readonly waitingFor?: "removal";
    }
  | { readonly phase: "failed"; readonly reason: string }
  | { readonly phase: "not-allowed" };

/**
 * Control-plane facts. Records with barrier semantics on an urgent lane, kept
 * as their own union because their consumers - the session shell, the sync
 * indicator, the mutation gate - are not the consumers of the record planes.
 */
export type EpicControlEvent =
  | {
      readonly kind: "permission-changed";
      readonly role: PermissionRole | null;
    }
  /** The current task lanes jointly establish an authoritative role. */
  | {
      readonly kind: "control-snapshot";
      readonly role: PermissionRole | null;
    }
  | {
      readonly kind: "cloud-sync-status";
      readonly status: EpicCloudSyncStatus;
      readonly durability: EpicCloudSyncDurability;
    }
  /** The host's complete dirty verdict for the current status cycle. */
  | { readonly kind: "dirty-snapshot"; readonly rootDirty: boolean }
  | {
      readonly kind: "epic-deleted";
      readonly attribution: EpicDeletedAttribution;
    }
  | { readonly kind: "migration"; readonly migration: EpicMigrationEvent }
  | { readonly kind: "chat-migration"; readonly change: ChatMigrationChange }
  /**
   * The transport moved. Reported by the adapter through
   * `AdapterHost.reportStatus` and routed here by the runtime, because what
   * follows a close is a policy decision (migration-error modal vs snapshot
   * error vs auth recovery) and policy belongs to the replica, not to the
   * component that noticed the socket.
   */
  | {
      readonly kind: "transport-status";
      readonly continuity: StreamContinuity;
      readonly status: StreamConnectionStatus;
      readonly reason: StreamCloseReason | null;
      /**
       * Capture durability support on open to avoid racing the first status
       * frame. `epic.subscribe@1.4` and `@1.5` can report durability before
       * the `@1.6` legs exist, so early silence gives no reassurance. The
       * status lane supports it in snapshots and `cloudSyncStatus`.
       */
      readonly durabilityStatusNegotiated: boolean;
      /**
       * Whether this transition opens and closes the CONTROL SNAPSHOT CYCLE -
       * true for every socket that carries the control snapshot itself, false
       * for a lane that merely rides alongside one.
       *
       * The single `@1` socket owns the cycle. With split lanes, only status
       * supplies control snapshots. Records shares the close policy but its
       * reconnect must never clear the fresh snapshot flag because it cannot
       * reopen the write gate.
       */
      readonly ownsControlCycle: boolean;
      /**
       * Whether the socket reporting this transition is the one that DELIVERS
       * RECORD ROWS.
       *
       * `@1` carries records and owns control on one socket. Separate lanes
       * share close handling but only the records lane supplies rows. A
       * blended open status can hide a records reconnect and let stale
       * comment threads outrank a fresher poll.
       */
      readonly carriesRecords: boolean;
    };

/** Writes and ephemeral presence sent on a subscribed artifact body. */
export type EpicOutboundRequest =
  | {
      readonly kind: "room-update";
      readonly artifactRoomId: string;
      readonly update: Uint8Array;
      /** What `update` places again of earlier documents, or null. */
      readonly placed: ArtifactPlacing | null;
    }
  | {
      readonly kind: "room-awareness";
      readonly artifactRoomId: string;
      readonly frame: Uint8Array;
    };
