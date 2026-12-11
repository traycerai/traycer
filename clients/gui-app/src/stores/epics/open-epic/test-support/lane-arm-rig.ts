/**
 * The rig for suites that drive a lane-arm session's two lanes by hand: the
 * store opened over an in-process runtime worker with the lane factories
 * captured, so a case delivers each lane's frames itself. Not pool-served: the
 * serving host is the helper's own, never the pool's.
 */
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV13 } from "@traycer/protocol/host/epic/status-subscribe";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusTransitionFrame,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type {
  EpicStateDeltaFrame,
  EpicStateSnapshotFrame,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type {
  ArtifactStreamClientFactory,
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type {
  EpicLaneSelectionSources,
  EpicLaneUnaries,
} from "../runtime/epic-replica-runtime";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "./open-store-for-test";

const EPIC_ID = "epic-lane-authority-replacement";

export interface LaneRigOptions {
  /** Explicit, exactly as the sibling open-cycle suite's rig: no default. */
  readonly unaries: EpicLaneUnaries;
}

export interface LaneRig {
  readonly handle: OpenedStoreForTest;
  /**
   * The two lane sockets' `onConnectionStatus("open", null)`. Called once at
   * the rig's cold open; the replacement test never calls it again, because
   * the whole point is that no transport event accompanies a replacement.
   */
  readonly openLaneSockets: () => void;
  /** Deliver a status snapshot at the given epoch, on the LATEST factory call. */
  readonly deliverStatusSnapshot: (
    authorityEpoch: string,
    facts: LaneStatusFacts,
  ) => void;
  /**
   * An editor's `@1.3` status snapshot whose chat migration results belong to
   * `generation`, on the LATEST factory call.
   */
  readonly deliverChatMigrationSnapshot: (
    authorityEpoch: string,
    generation: string,
  ) => void;
  /** Deliver a status transition frame on the LATEST factory call. */
  readonly deliverStatusTransition: (frame: EpicStatusTransitionFrame) => void;
  /** The status socket drops and comes back as a new subscription. */
  readonly reconnectStatusLane: () => void;
  /** The status socket drops with its subscription gone, and nothing has reopened it yet. */
  readonly dropStatusLane: () => void;
  /** The status socket drops, its subscription held for a resume. */
  readonly holdStatusLane: () => void;
  /** The dropped status socket resumes its subscription. */
  readonly resumeStatusLane: () => void;
  /** Deliver a state snapshot at the given epoch/basis/position. */
  readonly deliverStateSnapshot: (
    authorityEpoch: string,
    basis: "cold" | "authorityEpochChanged",
    position: number,
  ) => void;
  /** A state snapshot that holds these tombstones, replacing every row. */
  readonly deliverStateTombstones: (
    authorityEpoch: string,
    basis: "cold" | "authorityEpochChanged",
    position: number,
    deletedArtifacts: EpicStateSnapshotFrame["deletedArtifacts"],
  ) => void;
  /** One commit on the state lane. */
  readonly deliverStateDelta: (
    authorityEpoch: string,
    seq: number,
    changes: LaneStateChanges,
  ) => void;
  /** How many times each lane's stream factory has been invoked. */
  readonly statusFactoryInvocations: () => number;
  readonly stateFactoryInvocations: () => number;
}

/** What one state commit changes, of the categories a suite drives. */
export interface LaneStateChanges {
  readonly artifactTombstones: EpicStateDeltaFrame["artifactTombstones"];
  readonly epicMeta: EpicStateDeltaFrame["epicMeta"];
}

/** What a status snapshot says about the viewer's role and the task's deletion. */
export interface LaneStatusFacts {
  readonly permissionRole: "editor" | null;
  readonly deletion:
    | { readonly state: "none" }
    | {
        readonly state: "deleted";
        readonly attribution: {
          readonly deletedByDisplayName: string | null;
          readonly deletedByTraycerUserId: string | null;
        };
      };
}

/** An editor on a task that is not deleted: the rig's ordinary snapshot. */
export const EDITOR_OF_LIVE_TASK: LaneStatusFacts = {
  permissionRole: "editor",
  deletion: { state: "none" },
};

function statusSnapshot(
  authorityEpoch: string,
  facts: LaneStatusFacts,
  chatMigrationGeneration: string | null,
): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV13.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    securityEpoch: 1,
    // EDITOR: this suite's write-gate assertions are incidental to its real
    // subject (the transport legs and the pill), but a role that grants no
    // write access would still shut writes for a second, unrelated reason.
    permissionRole: facts.permissionRole,
    cloudSyncStatus: "connected",
    // The durability leg, and it has to be STATED. This lane reports
    // `peerSpeaksDurabilityLegs: true` unconditionally (see
    // `durabilityLegsOf` in `epic-status-lane-adapter.ts`), so an omitted
    // `durability` here is not "a peer that predates the datum" - it is the
    // wire's stated UNKNOWN, and `syncedClaimIsHonest` refuses the green claim
    // over it. A frame without this key made the pill read `connected`, which
    // is the correct rendering of that frame and not the state this case is
    // about: its subject is the transport legs across an authority
    // replacement, over an epic that really is durable in the cloud.
    durability: "cloud",
    dirty: false,
    migration: null,
    deletion: facts.deletion,
    ...(chatMigrationGeneration === null ? {} : { chatMigrationGeneration }),
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a status snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

function stateSnapshot(
  authorityEpoch: string,
  basis: "cold" | "authorityEpochChanged",
  position: number,
  deletedArtifacts: EpicStateSnapshotFrame["deletedArtifacts"],
): EpicStateSnapshotFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    basis,
    position,
    reconciledWithCloud: true,
    artifactRecords: [],
    deletedArtifacts,
    commentThreads: [],
    roleClaims: { revision: 1, claims: [] },
    epicMeta: {
      revision: 1,
      meta: { title: "Lane epic", updatedAt: 1000 },
    },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a state snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

export function openLaneRig(options: LaneRigOptions): LaneRig {
  // The LATEST callbacks only, reassigned on every factory call - which is
  // exactly what a re-dial through `requestFreshSnapshot` produces: the
  // adapter's `openTransport()` calls the factory again, and this rig must
  // hand the newly opened socket's callbacks to whatever drives it next.
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let stateCallbacks: EpicStateStreamCallbacks | null = null;
  let statusFactoryInvocations = 0;
  let stateFactoryInvocations = 0;

  const statusFactory: EpicStatusStreamClientFactory = (_epicId, callbacks) => {
    statusFactoryInvocations += 1;
    statusCallbacks = callbacks;
    return { close: () => undefined };
  };
  const stateFactory: EpicStateStreamClientFactory = (_epicId, callbacks) => {
    stateFactoryInvocations += 1;
    stateCallbacks = callbacks;
    return { close: () => undefined };
  };
  const artifactFactory: ArtifactStreamClientFactory = () => ({
    applyUpdate: () => undefined,
    awareness: () => undefined,
    close: () => undefined,
  });

  const laneSelection: EpicLaneSelectionSources = {
    // Declared support, as the sibling open-cycle suite does: this suite is
    // about what a lane-arm SESSION does once installed, not about how it
    // gets chosen.
    support: () => "supported",
    subscribeSupport: () => () => {},
    unaries: options.unaries,
    stateStreamClientFactory: stateFactory,
    statusStreamClientFactory: statusFactory,
    artifactStreamClientFactory: artifactFactory,
  };

  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: {
      streamClientFactory: () => {
        throw new Error(
          "the legacy stream must not open: this suite is the LANE arm",
        );
      },
      laneSelection,
    },
    writeCommand: null,
  });

  function openLaneSockets(): void {
    if (statusCallbacks === null || stateCallbacks === null) {
      throw new Error("the lane factories were not invoked");
    }
    statusCallbacks.onConnectionStatus("open", null, null, null);
    stateCallbacks.onConnectionStatus("open", null, null, null);
  }

  function deliverStatusSnapshot(
    authorityEpoch: string,
    facts: LaneStatusFacts,
  ): void {
    if (statusCallbacks === null) {
      throw new Error("the status lane factory was not invoked");
    }
    statusCallbacks.onSnapshot(
      statusSnapshot(authorityEpoch, facts, null),
      true,
    );
  }

  function deliverChatMigrationSnapshot(
    authorityEpoch: string,
    generation: string,
  ): void {
    if (statusCallbacks === null) {
      throw new Error("the status lane factory was not invoked");
    }
    statusCallbacks.onSnapshot(
      statusSnapshot(authorityEpoch, EDITOR_OF_LIVE_TASK, generation),
      true,
    );
  }

  function dropStatusLane(): void {
    if (statusCallbacks === null) {
      throw new Error("the status lane factory was not invoked");
    }
    statusCallbacks.onConnectionStatus("reconnecting", null, null, null);
  }

  function holdStatusLane(): void {
    statusCallbacks?.onConnectionStatus("reconnecting", null, null, "held");
  }

  function resumeStatusLane(): void {
    statusCallbacks?.onConnectionStatus("open", null, null, "continued");
  }

  function reconnectStatusLane(): void {
    dropStatusLane();
    statusCallbacks?.onConnectionStatus("open", null, null, null);
  }

  function deliverStatusTransition(frame: EpicStatusTransitionFrame): void {
    if (statusCallbacks === null) {
      throw new Error("the status lane factory was not invoked");
    }
    statusCallbacks.onTransition(frame, true);
  }

  function deliverStateSnapshot(
    authorityEpoch: string,
    basis: "cold" | "authorityEpochChanged",
    position: number,
  ): void {
    if (stateCallbacks === null) {
      throw new Error("the state lane factory was not invoked");
    }
    stateCallbacks.onSnapshot(
      stateSnapshot(authorityEpoch, basis, position, []),
    );
  }

  function deliverStateTombstones(
    authorityEpoch: string,
    basis: "cold" | "authorityEpochChanged",
    position: number,
    deletedArtifacts: EpicStateSnapshotFrame["deletedArtifacts"],
  ): void {
    if (stateCallbacks === null) {
      throw new Error("the state lane factory was not invoked");
    }
    stateCallbacks.onSnapshot(
      stateSnapshot(authorityEpoch, basis, position, deletedArtifacts),
    );
  }

  function deliverStateDelta(
    authorityEpoch: string,
    seq: number,
    changes: LaneStateChanges,
  ): void {
    if (stateCallbacks === null) {
      throw new Error("the state lane factory was not invoked");
    }
    const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch,
      seq,
      artifactUpserts: [],
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      roleClaims: null,
      ...changes,
    });
    if (parsed.kind !== "delta") {
      throw new Error(`expected a state delta, got ${parsed.kind}`);
    }
    stateCallbacks.onDelta(parsed);
  }

  return {
    handle,
    openLaneSockets,
    deliverStatusSnapshot,
    deliverChatMigrationSnapshot,
    deliverStatusTransition,
    reconnectStatusLane,
    dropStatusLane,
    holdStatusLane,
    resumeStatusLane,
    deliverStateSnapshot,
    deliverStateTombstones,
    deliverStateDelta,
    statusFactoryInvocations: () => statusFactoryInvocations,
    stateFactoryInvocations: () => stateFactoryInvocations,
  };
}
