/** Projects a real decoded records-lane snapshot, including its tombstones. */
import { expect, it } from "vitest";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import type { EpicStateSubscribeServerFrameV11 } from "@traycer/protocol/host/epic/state-subscribe";
import {
  composeEpicProjection,
  type ProjectionInputs,
} from "@/stores/epics/open-epic/projection-helpers";
import { createEpicStateLaneAdapter } from "@traycer-clients/shared/epic-lanes";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { RuntimeEnvironment } from "@traycer-clients/shared/replica-runtime";
import {
  createEpicLaneStateReplica,
  laneRawProjectionSources,
} from "@/stores/epics/open-epic/runtime/epic-lane-state-replica";
import { EMPTY_PENDING_OVERLAY } from "@/stores/epics/open-epic/pending-metadata-overlay";
import {
  EMPTY_CHATS_SLICE,
  type EpicProjectedSlices,
} from "@/stores/epics/open-epic/types";

const EPOCH = "epoch-equiv";
const VIEWER = "user-a";

/**
 * The adapter host's environment. Inert on purpose: the records adapter reads
 * nothing off it on the snapshot path, and a real clock or scheduler here would
 * be a nondeterminism this comparison has no use for.
 */
const TEST_ENVIRONMENT: RuntimeEnvironment = {
  clock: { now: () => 0 },
  scheduler: {
    schedule: () => ({ cancel: () => {} }),
    scheduleMicrotask: (callback: () => void) => {
      callback();
    },
  },
  logger: {
    debug: () => {},
    warn: () => {},
    error: () => {},
  },
};

/**
 * ONE description of an epic's content. Both heads are materialised from this
 * and nothing else, so "identical epic content" is a property of the fixture
 * rather than of two hand-kept-in-sync literals.
 */
interface OlderEpicContent {
  readonly title: string;
  readonly updatedAt: number;
  readonly artifacts: readonly {
    readonly id: string;
    readonly kind: "spec" | "ticket";
    readonly title: string;
    readonly folderName: string;
    readonly parentId: string | null;
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly createdManually: boolean;
    readonly status: number;
    readonly assignee: string;
  }[];
  readonly deleted: readonly {
    readonly id: string;
    readonly kind: "spec" | "ticket";
    readonly title: string;
    readonly deletedAt: string;
    readonly status: number;
  }[];
}

const CONTENT: OlderEpicContent = {
  title: "Equivalence epic",
  updatedAt: 4_242,
  artifacts: [
    {
      id: "spec-root",
      kind: "spec",
      title: "Root spec",
      folderName: "root-spec",
      parentId: null,
      createdAt: 100,
      updatedAt: 200,
      createdManually: true,
      status: 0,
      assignee: "",
    },
    {
      id: "ticket-child",
      kind: "ticket",
      title: "Child ticket",
      folderName: "child-ticket",
      parentId: "spec-root",
      createdAt: 300,
      updatedAt: 400,
      createdManually: false,
      status: 1,
      assignee: "someone",
    },
    {
      // An orphan: its parent does not exist, so the tree must promote it to a
      // root. The promotion happens in the SHARED tail, so both heads must
      // agree on it for free - which is the point.
      id: "spec-orphan",
      kind: "spec",
      title: "Orphan spec",
      folderName: "orphan-spec",
      parentId: "does-not-exist",
      createdAt: 500,
      updatedAt: 600,
      createdManually: true,
      status: 0,
      assignee: "",
    },
  ],
  deleted: [
    {
      id: "ticket-gone",
      kind: "ticket",
      title: "Deleted ticket",
      deletedAt: "2026-02-02T00:00:00.000Z",
      status: 2,
    },
    {
      id: "spec-gone",
      kind: "spec",
      title: "Deleted spec",
      deletedAt: "2026-02-03T00:00:00.000Z",
      status: 0,
    },
  ],
};

function snapshotFrame(
  content: OlderEpicContent,
): Extract<EpicStateSubscribeServerFrameV11, { kind: "snapshot" }> {
  const parsed: EpicStateSubscribeServerFrameV11 =
    epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: EPOCH,
      basis: "cold",
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: content.artifacts.map((artifact, index) =>
        artifact.kind === "ticket"
          ? {
              kind: "ticket",
              id: artifact.id,
              folderName: artifact.folderName,
              title: artifact.title,
              createdAt: artifact.createdAt,
              updatedAt: artifact.updatedAt,
              createdManually: artifact.createdManually,
              parentId: artifact.parentId,
              assignee: artifact.assignee,
              status: artifact.status,
              revision: index + 1,
            }
          : {
              kind: "spec",
              id: artifact.id,
              folderName: artifact.folderName,
              title: artifact.title,
              createdAt: artifact.createdAt,
              updatedAt: artifact.updatedAt,
              createdManually: artifact.createdManually,
              parentId: artifact.parentId,
              revision: index + 1,
            },
      ),
      deletedArtifacts: content.deleted.map((tombstone, index) =>
        tombstone.kind === "ticket"
          ? {
              kind: "ticket",
              id: tombstone.id,
              title: tombstone.title,
              deletedAt: tombstone.deletedAt,
              status: tombstone.status,
              revision: index + 1,
            }
          : {
              kind: "spec",
              id: tombstone.id,
              title: tombstone.title,
              deletedAt: tombstone.deletedAt,
              revision: index + 1,
            },
      ),
      commentThreads: [],
      epicMeta: {
        revision: 1,
        meta: { title: content.title, updatedAt: content.updatedAt },
      },
    });
  if (parsed.kind !== "snapshot") throw new Error("expected a snapshot frame");
  return parsed;
}

const INPUTS: ProjectionInputs = {
  chatRecords: EMPTY_CHATS_SLICE,
  pendingOverlay: EMPTY_PENDING_OVERLAY,
  reportDeadMutations: null,
};

function laneProjectionThroughAdapter(): EpicProjectedSlices {
  const replica = createEpicLaneStateReplica({
    getCurrentUserId: () => VIEWER,
    isDisposed: () => false,
    onChanged: () => {},
  });
  const captured: { callbacks: EpicStateStreamCallbacks | null } = {
    callbacks: null,
  };
  const adapter = createEpicStateLaneAdapter({
    epicId: "epic-1",
    streamClientFactory: (_epicId, callbacks) => {
      captured.callbacks = callbacks;
      return { close: () => {} };
    },
    readAppliedCursor: () => replica.appliedCursor(),
    isDisposed: () => false,
  });
  adapter.attach({
    environment: TEST_ENVIRONMENT,
    emit: (event) => {
      replica.apply(event);
    },
    reportResume: () => {},
    reportStatus: () => {},
    requestReplacement: () => {},
  });
  const callbacks = captured.callbacks;
  if (callbacks === null) throw new Error("adapter never opened a client");
  callbacks.onSnapshot(snapshotFrame(CONTENT));
  return composeEpicProjection(
    laneRawProjectionSources(replica.slices()),
    INPUTS,
  );
}

it("projects the header, tree and tombstone fields through the records subscription", () => {
  const projection = laneProjectionThroughAdapter();
  expect(projection.epic).toEqual({
    title: CONTENT.title,
    updatedAt: CONTENT.updatedAt,
  });
  expect(projection.artifacts.allIds.slice().sort()).toEqual([
    "spec-orphan",
    "spec-root",
    "ticket-child",
  ]);
  expect(projection.artifacts.byId["ticket-child"]).toMatchObject({
    kind: "ticket",
    title: "Child ticket",
    artifactRoomId: null,
    status: 1,
  });
  expect(projection.tree.rootIds.slice().sort()).toEqual([
    "spec-orphan",
    "spec-root",
  ]);
  expect(projection.tree.childrenByParent["spec-root"]).toEqual([
    "ticket-child",
  ]);
  expect(projection.deletedArtifacts.allIds.slice().sort()).toEqual([
    "spec-gone",
    "ticket-gone",
  ]);
  expect(projection.deletedArtifacts.byId["ticket-gone"].status).toBe(2);
  expect(projection.deletedArtifacts.byId["spec-gone"].status).toBeNull();
});
