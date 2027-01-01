/**
 * The `epic.status.subscribe@1.0` adapter - the control lane's decode half.
 *
 * Migration failure is a status event. The control lane stays open so the
 * modal can observe a retry. It also carries access and availability changes.
 *
 * ## No resume cursor, so the snapshot has to be complete
 *
 * With no delta log, the next snapshot must restore current state after
 * a disconnect. Project transitions from the snapshot where established.
 * Before open, the host cannot distinguish offline edits from synced data.
 * A null `dirty` emits no dirty event. A new consumer stays at unknown
 * until a boolean arrives.
 * Emitting false would claim that unsynced work was safe.
 *
 * ## The two replacement reasons only this lane can name
 *
 * Records see a replacement through the snapshot basis. Status also knows
 * whether the previous authority epoch had a migration in flight. Remember
 * that fact because completion is an epoch change with no completed frame.
 */
import type { EpicArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import type {
  AdapterDescriptor,
  AdapterDetachReason,
  AdapterHost,
  ControlEvent,
  LaneAdapter,
  MigrationStatus,
  ResumeOffer,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import {
  authorityEpochTransition,
  createGenerationGuard,
  securityEpochTransition,
} from "@traycer-clients/shared/replica-runtime";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusStreamCallbacks,
  EpicStatusTransitionFrame,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { EpicCloudSyncDurability } from "@traycer-clients/shared/epic/epic-status";
import type {
  EpicConversionLoss,
  EpicMigrationStatus,
  EpicStatusDurabilityLegs,
} from "@traycer/protocol/host/epic/status-subscribe";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import { isWritablePermissionRole } from "@traycer-clients/shared/epic/permission-role";
import { EPIC_STATUS_LANE_ID } from "./lane-events";

/**
 * Read support from the negotiated minor. Missing durability means unknown
 * from 1.1 onward, while 1.0 cannot report it. Confusing the two can make
 * an unknown sync state look safe or imply an unsupported host answered.
 */
function durabilityLegsOf(
  frame: EpicStatusDurabilityLegs &
    Pick<
      EpicStatusSnapshotFrame,
      | "artifactSync"
      | "liveUpdatesDelayed"
      | "outboundSyncBlocked"
      | "refusedChanges"
    > & {
      // Only `@1.5` frames declare it, so it is not a `Pick` of the union.
      readonly conversionLoss?: EpicConversionLoss | undefined;
      // The same for `@1.6`.
      readonly lesson?: EpicMigrationLesson | undefined;
    },
  peerServesDurabilityLegs: boolean,
): EpicCloudSyncDurability {
  return {
    durability: frame.durability,
    pauseReason: frame.pauseReason,
    promotionState: frame.promotionState,
    localProtection: frame.localProtection,
    freshness: frame.freshness,
    peerSpeaksDurabilityLegs: peerServesDurabilityLegs,
    artifactSync: frame.artifactSync,
    liveUpdatesDelayed: frame.liveUpdatesDelayed,
    outboundSyncBlocked: frame.outboundSyncBlocked,
    refusedChanges: frame.refusedChanges,
    conversionLoss: frame.conversionLoss,
    lesson: frame.lesson,
  };
}

/** The subset of the control lane's stream client this adapter drives. */
export interface EpicStatusLaneStreamClient {
  close(): void;
}

export type EpicStatusStreamClientFactory = (
  epicId: string,
  callbacks: EpicStatusStreamCallbacks,
) => EpicStatusLaneStreamClient;

const EPIC_STATUS_DESCRIPTOR: AdapterDescriptor = {
  laneId: EPIC_STATUS_LANE_ID,
  kind: "lane",
  label: "epic.status.subscribe@1.0 (control lane)",
};

export interface EpicStatusLaneAdapterSources {
  readonly epicId: string;
  readonly environment: RuntimeEnvironment;
  readonly streamClientFactory: EpicStatusStreamClientFactory;
  readonly isDisposed: () => boolean;
  readonly onPairSupport?: (servesPair: boolean) => void;
  readonly onArtifactPair?: (event: EpicStatusArtifactPairEvent) => void;
  readonly onLegacySnapshot?: (authorityEpoch: string) => void;
}

export type EpicStatusArtifactPairEvent = {
  readonly kind: "snapshot" | "selected";
  readonly authorityEpoch: string;
  readonly pair: EpicArtifactPair | "none" | null;
};

export interface EpicStatusLaneAdapter extends LaneAdapter<ControlEvent> {
  /** See the records adapter: close before a local reseed, open after. */
  closeTransport(): void;
  openTransport(): void;
  /**
   * The epoch this lane is currently stamped with, or `null` before the first
   * snapshot.
   *
   * Read by the composition when it opens a body lane: `artifact.subscribe`
   * requires a non-null `authorityEpoch` on its open request, and an attach
   * made under an epoch the host is not serving is refused. Exposed here rather
   * than derived from the records lane's cursor because a body may legitimately
   * be attached before the records lane has produced any position at all.
   */
  observedAuthorityEpoch(): string | null;
}

/**
 * Wire phase describes the stage within a migration. Status describes its
 * lifecycle.
 *
 * A `running` status with no progress is `"started"` rather than a progress
 * event at `0 / 1`: the window between `migrationStarted` and the first
 * `migrationProgress` is real and a reconnect can land in it, and reporting a
 * determinate fraction the host has not measured is a claim nothing supports.
 */
function migrationStatusOf(wire: EpicMigrationStatus): MigrationStatus {
  switch (wire.state) {
    case "running": {
      const progress = wire.progress;
      if (progress === null) return { status: "started" };
      return {
        status: "progress",
        stage: progress.phase,
        chunksDone: progress.chunksDone,
        chunksTotal: progress.chunksTotal,
        ...(progress.waitingFor && { waitingFor: progress.waitingFor }),
      };
    }
    case "failed":
      // Older pools keep polling through ERASURE. Count the migration as
      // in flight even if the next frame is the completed task's snapshot.
      if (wire.reason === "ERASURE")
        return {
          status: "progress",
          stage: "prepare",
          chunksDone: 0,
          chunksTotal: 1,
          waitingFor: "removal",
        };
      return { status: "failed", reason: wire.reason };
    case "notAllowed":
      return { status: "not-allowed" };
  }
}

export function createEpicStatusLaneAdapter(
  sources: EpicStatusLaneAdapterSources,
): EpicStatusLaneAdapter {
  const { epicId, environment, streamClientFactory, isDisposed } = sources;

  const guard = createGenerationGuard();
  let host: AdapterHost<ControlEvent> | null = null;
  let client: EpicStatusLaneStreamClient | null = null;
  let observedEpoch: string | null = null;
  /**
   * Track migration from snapshots as well as transitions. A client joining
   * mid-migration misses migrationStarted but still needs to infer completion.
   */
  let migrationInFlight = false;
  /**
   * The security epoch observed under the CURRENT authority epoch, or `null`
   * before the first frame that carried one. Reset on an authority-epoch
   * change: a new replica restates every field, and comparing across the
   * restatement would double-report one event.
   */
  let observedSecurityEpoch: number | null = null;
  /** Whether the frame that carried it named a role. */
  let observedAccess = false;

  function closeStreamClient(): void {
    if (client === null) return;
    const active = client;
    client = null;
    active.close();
  }

  function accepts(generation: number): boolean {
    if (isDisposed()) return false;
    if (!guard.isCurrent(generation)) return false;
    return host !== null;
  }

  /**
   * The first observation sets a baseline for this authority epoch. On an
   * increase, rebuild unless both observations grant access. Switching
   * between owner and editor preserves access and rebuilding would discard
   * the open document and edits in flight.
   */
  function foldSecurityEpoch(
    frame: Pick<EpicStatusSnapshotFrame, "securityEpoch" | "permissionRole">,
  ): void {
    const previous = observedSecurityEpoch;
    const hadAccess = observedAccess;
    const { securityEpoch } = frame;
    observedSecurityEpoch = securityEpoch;
    observedAccess = grantedRole(frame.permissionRole) !== null;
    if (previous === null || securityEpoch <= previous) return;
    if (hadAccess && observedAccess) return;
    host?.requestReplacement(
      "security-epoch-changed",
      securityEpochTransition(securityEpoch),
    );
  }

  /**
   * Continue emitting after replacement so the new replica receives the
   * triggering frame's state.
   */
  function foldAuthorityEpoch(authorityEpoch: string): void {
    const previous = observedEpoch;
    if (previous === authorityEpoch) return;
    observedEpoch = authorityEpoch;
    if (previous === null) return;
    // Coalesce with the records lane by epoch because the two lanes can
    // report different reasons for the same replacement.
    host?.requestReplacement(
      migrationInFlight ? "migration-completed" : "authority-epoch-changed",
      authorityEpochTransition(authorityEpoch),
    );
    migrationInFlight = false;
    observedSecurityEpoch = null;
  }

  function buildCallbacks(generation: number): EpicStatusStreamCallbacks {
    const emit = (event: ControlEvent): void => {
      if (!accepts(generation)) return;
      host?.emit(event);
    };
    const emitMigration = (wire: EpicMigrationStatus): void => {
      const migration = migrationStatusOf(wire);
      migrationInFlight =
        migration.status === "started" || migration.status === "progress";
      emit({ kind: "migration", migration });
    };
    return {
      onSnapshot: (
        frame: EpicStatusSnapshotFrame,
        peerServesDurabilityLegs: boolean,
      ) => {
        if (!accepts(generation)) return;
        foldAuthorityEpoch(frame.authorityEpoch);
        // Fold authority first to clear the previous security baseline.
        // Either fold can synchronously reset the runtime and erase any
        // permissions or freshness emitted before it.
        foldSecurityEpoch(frame);
        // Emit the snapshot boundary before its contents. Individual events
        // look like deltas, so without this signal the freshness gate would
        // block writes and prevent the reconnect drain.
        emit({
          kind: "control-snapshot-complete",
          role: grantedRole(frame.permissionRole),
        });
        // Every field, restated, in the order a consumer needs them: the
        // permission verdict gates what the rest may do, so it lands first.
        const role = grantedRole(frame.permissionRole);
        // A pre-open status snapshot may precede authorization. Silence about
        // the role on that snapshot must leave the migration and opening UI up.
        if (
          role !== null ||
          !("artifactPair" in frame) ||
          frame.artifactPair === "none"
        ) {
          emit({
            kind: "permission-changed",
            role,
            canWrite: isWritablePermissionRole(role),
            securityEpoch: frame.securityEpoch,
          });
        }
        emit({
          kind: "cloud-sync-status",
          status: frame.cloudSyncStatus,
          observedAtMs: environment.clock.now(),
          durability: durabilityLegsOf(frame, peerServesDurabilityLegs),
        });
        // Emitted only when ESTABLISHED - see the module doc. `null` is the
        // host stating it cannot answer yet, and there is no event for that.
        if (frame.dirty !== null) {
          emit({ kind: "aggregate-dirty", dirty: frame.dirty });
        }
        if (frame.migration === null) migrationInFlight = false;
        else emitMigration(frame.migration);
        // Report a deleted epic from the snapshot even if the client missed the
        // change. Unknown and not-deleted states emit nothing.
        if (frame.deletion.state === "deleted") {
          emit({
            kind: "epic-deleted",
            deletedByDisplayName:
              frame.deletion.attribution.deletedByDisplayName,
            deletedByTraycerUserId:
              frame.deletion.attribution.deletedByTraycerUserId,
          });
        }
        // Every snapshot, with or without a generation: it empties the chat
        // migration's result, and the restatement that follows sets it again.
        // A host with no migration state for this lane sends no generation,
        // and then no result applies under this snapshot.
        emit({
          kind: "chat-migration-snapshot",
          generation: frame.chatMigrationGeneration ?? null,
        });
        if (!accepts(generation)) return;
        if ("artifactPair" in frame) {
          sources.onArtifactPair?.({
            kind: "snapshot",
            authorityEpoch: frame.authorityEpoch,
            pair: frame.artifactPair,
          });
        } else {
          sources.onLegacySnapshot?.(frame.authorityEpoch);
        }
      },
      onTransition: (
        frame: EpicStatusTransitionFrame,
        peerServesDurabilityLegs: boolean,
      ) => {
        if (!accepts(generation)) return;
        if (frame.kind === "artifactPairSelected") {
          sources.onArtifactPair?.({
            kind: "selected",
            authorityEpoch: frame.authorityEpoch,
            pair: frame.artifactPair,
          });
          return;
        }
        foldAuthorityEpoch(frame.authorityEpoch);
        switch (frame.kind) {
          case "permissionChanged": {
            // Check for a reset before emitting the role. No further snapshot
            // is guaranteed to restore permissions lost in a reset.
            foldSecurityEpoch(frame);
            emit({
              kind: "permission-changed",
              role: grantedRole(frame.permissionRole),
              canWrite: isWritablePermissionRole(
                grantedRole(frame.permissionRole),
              ),
              securityEpoch: frame.securityEpoch,
            });
            return;
          }
          case "cloudSyncStatus": {
            emit({
              kind: "cloud-sync-status",
              status: frame.status,
              observedAtMs: environment.clock.now(),
              durability: durabilityLegsOf(frame, peerServesDurabilityLegs),
            });
            return;
          }
          case "dirtyChanged": {
            // A plain boolean, and the first one after a null snapshot is what
            // establishes the fact: a consumer sitting on `unknown` leaves that
            // state here, not by timeout and not by assumption.
            emit({ kind: "aggregate-dirty", dirty: frame.dirty });
            return;
          }
          case "epicDeleted": {
            emit({
              kind: "epic-deleted",
              deletedByDisplayName: frame.attribution.deletedByDisplayName,
              deletedByTraycerUserId: frame.attribution.deletedByTraycerUserId,
            });
            return;
          }
          case "migrationStarted":
            emitMigration({ state: "running", progress: null });
            return;
          case "migrationProgress":
            emitMigration({ state: "running", progress: frame });
            return;
          case "migrationFailed":
            emitMigration({ state: "failed", reason: frame.reason });
            return;
          case "migrationNotAllowed":
            emitMigration({ state: "notAllowed" });
            return;
          case "chatMigrationResult": {
            const {
              kind: _kind,
              authorityEpoch: _authorityEpoch,
              hasBinaryPayload: _hasBinaryPayload,
              ...result
            } = frame;
            emit({ kind: "chat-migration-result", frame: result });
            return;
          }
        }
      },
      onConnectionStatus: (status, reason, _retryCause, continuity) => {
        if (!accepts(generation)) return;
        host?.reportStatus({
          connection: status,
          continuity,
          closeReason: status === "closed" ? reason : null,
        });
      },
      onPairSupport: (servesPair) => {
        if (accepts(generation)) sources.onPairSupport?.(servesPair);
      },
    };
  }

  function openStreamClient(): void {
    const generation = guard.next();
    client = streamClientFactory(epicId, buildCallbacks(generation));
  }

  return {
    descriptor: EPIC_STATUS_DESCRIPTOR,

    attach(nextHost: AdapterHost<ControlEvent>): void {
      host = nextHost;
      openStreamClient();
    },

    /** Resume from a complete snapshot because there is no delta journal. */
    resumeOffer(): ResumeOffer {
      return null;
    },

    observedAuthorityEpoch: () => observedEpoch,

    detach(_reason: AdapterDetachReason): void {
      guard.next();
      host = null;
      closeStreamClient();
      // Deliberately NOT cleared: `observedAuthorityEpoch` is what a body lane
      // attaches under, and a detach that forgot it would make every reattach
      // wait for a fresh snapshot before it could name a generation. The epoch
      // is a fact about the host's replica, not about this socket.
    },

    closeTransport(): void {
      guard.next();
      closeStreamClient();
    },

    openTransport(): void {
      openStreamClient();
    },
  };
}
