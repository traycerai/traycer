/**
 * The rig for suites that drive a lane-arm session's two lanes by hand: the
 * store opened over an in-process runtime worker with the lane factories
 * captured, so a case delivers each lane's frames itself. Not pool-served: the
 * serving host is the helper's own, never the pool's.
 */
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import type { EpicStatusTransitionFrame } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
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
import {
  laneStateSnapshot,
  laneStatusSnapshot,
  type LaneTaskDeletion,
} from "./lane-session-fixture";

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
  readonly openStateLaneSocket: () => void;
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
  readonly deletion: LaneTaskDeletion;
}

/** An editor on a task that is not deleted: the rig's ordinary snapshot. */
export const EDITOR_OF_LIVE_TASK: LaneStatusFacts = {
  permissionRole: "editor",
  deletion: { state: "none" },
};

export function openLaneRig(options: LaneRigOptions): LaneRig {
  return openLaneRigWithStatusStream(options, null, EPIC_ID);
}

export function openLaneRigOverStatusStream(
  options: LaneRigOptions,
  statusFactory: EpicStatusStreamClientFactory,
  epicId: string,
): LaneRig {
  return openLaneRigWithStatusStream(options, statusFactory, epicId);
}

function openLaneRigWithStatusStream(
  options: LaneRigOptions,
  statusFactoryOverride: EpicStatusStreamClientFactory | null,
  epicId: string,
): LaneRig {
  // The LATEST callbacks only, reassigned on every factory call - which is
  // exactly what a re-dial through `requestFreshSnapshot` produces: the
  // adapter's `openTransport()` calls the factory again, and this rig must
  // hand the newly opened socket's callbacks to whatever drives it next.
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let stateCallbacks: EpicStateStreamCallbacks | null = null;
  let statusFactoryInvocations = 0;
  let stateFactoryInvocations = 0;

  const statusFactory: EpicStatusStreamClientFactory =
    statusFactoryOverride ??
    ((_epicId, callbacks) => {
      statusFactoryInvocations += 1;
      statusCallbacks = callbacks;
      return { close: () => undefined };
    });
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
    epicId,
    userId: null,
    factories: {
      laneSelection,
    },
    writeCommand: null,
  });

  function openLaneSockets(): void {
    if (statusCallbacks === null || stateCallbacks === null) {
      throw new Error("the lane factories were not invoked");
    }
    statusCallbacks.onConnectionStatus("open", null, null, null);
    openStateLaneSocket();
  }

  function openStateLaneSocket(): void {
    if (stateCallbacks === null) {
      throw new Error("the state lane factory was not invoked");
    }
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
      laneStatusSnapshot({
        authorityEpoch,
        permissionRole: facts.permissionRole,
        deletion: facts.deletion,
        chatMigrationGeneration: null,
      }),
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
      laneStatusSnapshot({
        authorityEpoch,
        permissionRole: EDITOR_OF_LIVE_TASK.permissionRole,
        deletion: EDITOR_OF_LIVE_TASK.deletion,
        chatMigrationGeneration: generation,
      }),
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
      laneStateSnapshot({
        authorityEpoch,
        basis,
        position,
        title: "Lane epic",
        artifactRecords: [],
        deletedArtifacts: [],
        commentThreads: [],
      }),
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
      laneStateSnapshot({
        authorityEpoch,
        basis,
        position,
        title: "Lane epic",
        artifactRecords: [],
        deletedArtifacts,
        commentThreads: [],
      }),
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
    openStateLaneSocket,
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
