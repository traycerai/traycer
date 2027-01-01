import { describe, expect, it } from "vitest";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import type { EpicStateSubscribeServerFrameV11 } from "@traycer/protocol/host/epic/state-subscribe";
import type {
  EpicStateLaneEvent,
  EpicStateRow,
} from "@traycer-clients/shared/epic-lanes";
import {
  EPIC_STATE_LANE_ID,
  artifactRowId,
  EPIC_META_ROW_ID,
} from "@traycer-clients/shared/epic-lanes";
import type { RecordRow } from "@traycer-clients/shared/replica-runtime";
import type { EpicRecordsProjection } from "../epic-runtime-projection";
import { createTransactionalProjectionSink } from "@traycer-clients/shared/replica-runtime";
import type { EpicSessionFacts } from "../session-facts";
import {
  createEpicLaneStateReplica,
  EMPTY_LANE_STATE_SLICES,
  type EpicLaneStateSlices,
} from "../epic-lane-state-replica";
import { createEpicRecordsReplica } from "../epic-records-replica";
import type { EpicRecordsReplica } from "../epic-records-replica";
import { EMPTY_RECORDS_PROJECTION } from "../epic-runtime-projection";
import type { EpicWriteCommandIntent } from "../epic-write-command";
import { createRendererRuntimeEnvironment } from "../runtime-environment";
import { readEpicWriteAdoptionProof } from "../epic-write-adoption-baseline";

const TASK_ID = "adoption-task";
const EPOCH = "adoption-epoch";

type SnapshotFrame = Extract<
  EpicStateSubscribeServerFrameV11,
  { kind: "snapshot" }
>;

function parsedSnapshot(
  artifacts: readonly unknown[],
  title: string,
): SnapshotFrame {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: EPOCH,
    basis: "cold",
    position: 1,
    reconciledWithCloud: true,
    artifactRecords: artifacts,
    deletedArtifacts: [],
    commentThreads: [],
    epicMeta: { revision: 1, meta: { title, updatedAt: 10 } },
  });
  if (frame.kind !== "snapshot") throw new Error("expected a lane snapshot");
  return frame;
}

function olderArtifactWire(args: {
  readonly id: string;
  readonly kind: "spec" | "ticket" | "story";
  readonly title?: string;
  readonly parentId?: string | null;
  readonly createdAt?: number;
  readonly status?: number;
  readonly revision?: number;
}): Record<string, unknown> {
  const base = {
    id: args.id,
    folderName: `${args.id}-folder`,
    title: args.title ?? `Title ${args.id}`,
    createdAt: args.createdAt ?? 1,
    updatedAt: 2,
    createdManually: true,
    parentId: args.parentId ?? null,
    revision: args.revision ?? 1,
  };
  if (args.kind === "spec") return { kind: "spec", ...base };
  return {
    kind: args.kind,
    ...base,
    assignee: "",
    status: args.status ?? 0,
  };
}

function stateSlices(
  artifacts: readonly unknown[],
  title: string,
): EpicLaneStateSlices {
  const frame = parsedSnapshot(artifacts, title);
  const rows: RecordRow<EpicStateRow>[] = [
    ...frame.artifactRecords.map((record) => ({
      rowId: artifactRowId(record.id),
      revision: record.revision,
      row: {
        kind: "artifact" as const,
        record: { ...record, layout: "folder" as const },
      },
    })),
    {
      rowId: EPIC_META_ROW_ID,
      revision: frame.epicMeta.revision,
      row: { kind: "epic-meta", meta: frame.epicMeta.meta },
    },
  ];
  const lane = createEpicLaneStateReplica({
    getCurrentUserId: () => "viewer",
    isDisposed: () => false,
    onChanged: () => undefined,
  });
  const event: EpicStateLaneEvent = {
    kind: "record-snapshot",
    watermark: { authorityEpoch: EPOCH, lane: EPIC_STATE_LANE_ID, position: 1 },
    rows,
    trust: "reconciled-with-cloud",
    cause: "initial",
  };
  lane.apply(event);
  return lane.slices();
}

interface Rig {
  readonly records: EpicRecordsReplica;
  readonly update: (artifacts: readonly unknown[]) => void;
  readonly updateTitle: (title: string) => void;
  readonly permission: (role: "editor" | "owner" | null) => void;
  readonly freshness: (fresh: boolean) => void;
}

function rig(): Rig {
  return rigWithState(
    [olderArtifactWire({ id: "source", kind: "ticket" })],
    "Task title",
  );
}

function rigWithState(
  initialArtifacts: readonly unknown[],
  title: string | null,
): Rig {
  let role: "editor" | "owner" | null = "editor";
  let fresh = true;
  const session: EpicSessionFacts = {
    transportStatus: () => "open",
    permissionRole: () => role,
    writeGateRole: () => role,
    isWritableRole: () => role === "editor" || role === "owner",
    hasFreshRootSnapshotForOpenCycle: () => fresh,
    canSendBodyWrites: () => fresh && (role === "editor" || role === "owner"),
    degradedReason: () => null,
  };
  const sink = createTransactionalProjectionSink<EpicRecordsProjection>(
    EMPTY_RECORDS_PROJECTION,
    () => undefined,
  );
  const records = createEpicRecordsReplica({
    epicId: TASK_ID,
    environment: createRendererRuntimeEnvironment(),
    session,
    sink,
    getCurrentUserId: () => "viewer",
    servingHostId: () => "host-serving",
    divergentRoomIds: () => [],
    isDisposed: () => false,
    commandIdFactory: { next: () => "adoption-command" },
    onCommandReconciled: () => undefined,
  });
  records.attachLaneHead();
  records.applyLaneState(
    title === null
      ? EMPTY_LANE_STATE_SLICES
      : stateSlices(initialArtifacts, title),
  );
  records.publishLaneSnapshotLoaded();
  return {
    records,
    update: (artifacts) =>
      records.applyLaneState(stateSlices(artifacts, "Task title")),
    updateTitle: (nextTitle) =>
      records.applyLaneState(stateSlices(initialArtifacts, nextTitle)),
    permission: (nextRole) => {
      role = nextRole;
    },
    freshness: (nextFresh) => {
      fresh = nextFresh;
    },
  };
}

const titleIntent: EpicWriteCommandIntent = {
  kind: "update-epic-title",
  title: "New task title",
  updatedAt: 11,
};

describe("worker write adoption against the raw records lane", () => {
  it("captures and validates each of the five intents against the installed raw lane", () => {
    const tree = [
      olderArtifactWire({
        id: "source",
        kind: "ticket",
        title: "Source",
        status: 0,
      }),
      olderArtifactWire({
        id: "destination",
        kind: "spec",
        title: "Destination",
      }),
      olderArtifactWire({ id: "child", kind: "spec", parentId: "source" }),
    ];
    const cases: readonly EpicWriteCommandIntent[] = [
      titleIntent,
      { kind: "rename-artifact", artifactId: "source", title: "Renamed" },
      {
        kind: "update-artifact-status",
        artifactId: "source",
        artifactType: "ticket",
        status: 1,
      },
      {
        kind: "reparent-artifact",
        artifactId: "source",
        parentId: "destination",
      },
      { kind: "delete-artifact", artifactId: "source" },
    ];
    for (const intent of cases) {
      const { records } = rigWithState(tree, "Task title");
      const baseline = records.captureWriteAdoptionBaseline(intent);
      expect(baseline).not.toBeNull();
      if (baseline === null) throw new Error("expected a captured baseline");
      expect(records.validateWriteAdoption(intent, baseline)).toBe(true);
    }
  });

  it("binds task-title validation to the same task and original raw title", () => {
    const { records, updateTitle } = rigWithState([], "Task title");
    const baseline = records.captureWriteAdoptionBaseline(titleIntent);
    expect(baseline).toMatchObject({
      kind: "update-epic-title",
      taskId: TASK_ID,
    });
    if (baseline === null)
      throw new Error("expected a captured title baseline");
    expect(
      records.validateWriteAdoption(titleIntent, {
        ...baseline,
        taskId: "another-task",
      }),
    ).toBe(false);
    updateTitle("A changed original title");
    expect(records.validateWriteAdoption(titleIntent, baseline)).toBe(false);
  });

  it("requires the same artifact lineage and original rename field", () => {
    const intent: EpicWriteCommandIntent = {
      kind: "rename-artifact",
      artifactId: "source",
      title: "Renamed",
    };
    const source = olderArtifactWire({
      id: "source",
      kind: "ticket",
      title: "Before",
      createdAt: 10,
    });
    const { records, update } = rigWithState([source], "Task title");
    const baseline = records.captureWriteAdoptionBaseline(intent);
    expect(baseline).not.toBeNull();
    if (baseline === null)
      throw new Error("expected a captured rename baseline");
    if (baseline.kind !== "rename-artifact")
      throw new Error("expected rename evidence");
    expect(readEpicWriteAdoptionProof(structuredClone(baseline))).toEqual(
      baseline,
    );
    expect(
      records.validateWriteAdoption(intent, {
        ...baseline,
        artifact: { ...baseline.artifact, id: "another-row" },
      }),
    ).toBe(false);
    update([
      olderArtifactWire({
        id: "source",
        kind: "ticket",
        title: "Changed original",
        createdAt: 10,
      }),
    ]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    update([]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    update([
      olderArtifactWire({
        id: "source",
        kind: "story",
        title: "Before",
        createdAt: 10,
      }),
    ]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    update([
      olderArtifactWire({
        id: "source",
        kind: "ticket",
        title: "Before",
        createdAt: 11,
      }),
    ]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
  });

  it("requires a ticket or story of the captured kind and original status", () => {
    const intent: EpicWriteCommandIntent = {
      kind: "update-artifact-status",
      artifactId: "source",
      artifactType: "ticket",
      status: 2,
    };
    const { records, update } = rigWithState(
      [olderArtifactWire({ id: "source", kind: "ticket", status: 0 })],
      "Task title",
    );
    const baseline = records.captureWriteAdoptionBaseline(intent);
    expect(baseline).not.toBeNull();
    if (baseline === null)
      throw new Error("expected a captured status baseline");
    update([olderArtifactWire({ id: "source", kind: "story", status: 0 })]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    update([olderArtifactWire({ id: "source", kind: "ticket", status: 1 })]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
  });

  it("rejects changed source parents, reused or missing destinations, and raw cycles", () => {
    const intent: EpicWriteCommandIntent = {
      kind: "reparent-artifact",
      artifactId: "source",
      parentId: "destination",
    };
    const original = [
      olderArtifactWire({ id: "source", kind: "spec", parentId: "old-parent" }),
      olderArtifactWire({ id: "old-parent", kind: "spec" }),
      olderArtifactWire({ id: "destination", kind: "spec" }),
    ];
    const { records, update } = rigWithState(original, "Task title");
    const baseline = records.captureWriteAdoptionBaseline(intent);
    expect(baseline).not.toBeNull();
    if (baseline === null)
      throw new Error("expected a captured reparent baseline");
    update([
      olderArtifactWire({ id: "source", kind: "spec", parentId: null }),
      olderArtifactWire({ id: "old-parent", kind: "spec" }),
      olderArtifactWire({ id: "destination", kind: "spec" }),
    ]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    update([
      olderArtifactWire({ id: "source", kind: "spec", parentId: "old-parent" }),
      olderArtifactWire({ id: "old-parent", kind: "spec" }),
      olderArtifactWire({ id: "destination", kind: "ticket" }),
    ]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    update([
      olderArtifactWire({ id: "source", kind: "spec", parentId: "old-parent" }),
      olderArtifactWire({ id: "old-parent", kind: "spec" }),
      olderArtifactWire({ id: "destination", kind: "spec", createdAt: 2 }),
    ]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    update([
      olderArtifactWire({ id: "source", kind: "spec", parentId: "old-parent" }),
      olderArtifactWire({ id: "old-parent", kind: "spec" }),
    ]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    expect(
      rigWithState(
        [
          olderArtifactWire({ id: "source", kind: "spec" }),
          olderArtifactWire({
            id: "destination",
            kind: "spec",
            parentId: "source",
          }),
        ],
        "Task title",
      ).records.captureWriteAdoptionBaseline(intent),
    ).toBeNull();
  });

  it("tracks the delete root and every descendant identity and parent link", () => {
    const intent: EpicWriteCommandIntent = {
      kind: "delete-artifact",
      artifactId: "root",
    };
    const original = [
      olderArtifactWire({ id: "root", kind: "spec", parentId: "parent" }),
      olderArtifactWire({ id: "parent", kind: "spec" }),
      olderArtifactWire({ id: "child", kind: "ticket", parentId: "root" }),
      olderArtifactWire({ id: "branch", kind: "spec", parentId: "root" }),
      olderArtifactWire({ id: "grandchild", kind: "spec", parentId: "child" }),
    ];
    const { records, update } = rigWithState(original, "Task title");
    const baseline = records.captureWriteAdoptionBaseline(intent);
    expect(baseline).not.toBeNull();
    if (baseline === null)
      throw new Error("expected a captured delete baseline");
    update([
      ...original,
      olderArtifactWire({ id: "new-child", kind: "spec", parentId: "root" }),
    ]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    update([
      olderArtifactWire({ id: "root", kind: "spec", parentId: "parent" }),
      olderArtifactWire({ id: "parent", kind: "spec" }),
      olderArtifactWire({ id: "child", kind: "ticket", parentId: "root" }),
      olderArtifactWire({ id: "branch", kind: "spec", parentId: "root" }),
      olderArtifactWire({ id: "grandchild", kind: "spec", parentId: "branch" }),
    ]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    update([
      olderArtifactWire({ id: "root", kind: "spec", parentId: null }),
      olderArtifactWire({ id: "parent", kind: "spec" }),
      olderArtifactWire({ id: "child", kind: "ticket", parentId: "root" }),
      olderArtifactWire({ id: "branch", kind: "spec", parentId: "root" }),
      olderArtifactWire({ id: "grandchild", kind: "spec", parentId: "child" }),
    ]);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
  });

  it("refuses missing task/source/destination and targets already at the requested value", () => {
    expect(
      rigWithState([], null).records.captureWriteAdoptionBaseline(titleIntent),
    ).toBeNull();
    const rename: EpicWriteCommandIntent = {
      kind: "rename-artifact",
      artifactId: "missing",
      title: "New",
    };
    expect(
      rigWithState([], "Task title").records.captureWriteAdoptionBaseline(
        rename,
      ),
    ).toBeNull();
    const missingDestination: EpicWriteCommandIntent = {
      kind: "reparent-artifact",
      artifactId: "source",
      parentId: "missing",
    };
    expect(
      rigWithState(
        [olderArtifactWire({ id: "source", kind: "spec" })],
        "Task title",
      ).records.captureWriteAdoptionBaseline(missingDestination),
    ).toBeNull();
    expect(
      rigWithState([], "Task title").records.captureWriteAdoptionBaseline({
        ...titleIntent,
        title: "Task title",
      }),
    ).toBeNull();
    expect(
      rigWithState(
        [olderArtifactWire({ id: "source", kind: "ticket", title: "Same" })],
        "Task title",
      ).records.captureWriteAdoptionBaseline({
        kind: "rename-artifact",
        artifactId: "source",
        title: "Same",
      }),
    ).toBeNull();
    expect(
      rigWithState(
        [olderArtifactWire({ id: "source", kind: "ticket", status: 0 })],
        "Task title",
      ).records.captureWriteAdoptionBaseline({
        kind: "update-artifact-status",
        artifactId: "source",
        artifactType: "ticket",
        status: 0,
      }),
    ).toBeNull();
    expect(
      rigWithState(
        [olderArtifactWire({ id: "source", kind: "spec" })],
        "Task title",
      ).records.captureWriteAdoptionBaseline({
        kind: "reparent-artifact",
        artifactId: "source",
        parentId: null,
      }),
    ).toBeNull();
  });

  it("requires current write permission and a fresh successor cycle", () => {
    const intent: EpicWriteCommandIntent = {
      kind: "rename-artifact",
      artifactId: "source",
      title: "After",
    };
    const { records, permission, freshness } = rig();
    const baseline = records.captureWriteAdoptionBaseline(intent);
    expect(baseline).not.toBeNull();
    if (baseline === null)
      throw new Error("expected a captured rename baseline");
    permission(null);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
    permission("editor");
    freshness(false);
    expect(records.validateWriteAdoption(intent, baseline)).toBe(false);
  });

  it("vetoes a raw capture when an optimistic predecessor changes the displayed target", () => {
    const { records } = rig();
    const prior: EpicWriteCommandIntent = {
      kind: "rename-artifact",
      artifactId: "source",
      title: "Prior optimistic title",
    };
    expect(
      records.stampWriteCommand({
        commandId: "prior-command",
        intent: prior,
        state: "pending",
        delivery: "queued",
        issuedAtMs: 1,
        attempts: 0,
        expectedEntityVersion: null,
        resolution: null,
      }),
    ).toBe(true);
    expect(
      records.captureWriteAdoptionBaseline({
        kind: "rename-artifact",
        artifactId: "source",
        title: "Successor title",
      }),
    ).toBeNull();
  });

  it("adopts a Delete with zero creation times for its root and child", () => {
    const artifacts = [
      olderArtifactWire({ id: "root", kind: "spec", createdAt: 0 }),
      olderArtifactWire({
        id: "child",
        kind: "ticket",
        parentId: "root",
        createdAt: 0,
      }),
    ];
    const source = rigWithState(artifacts, "Task title");
    const successor = rigWithState(artifacts, "Task title");
    const intent: EpicWriteCommandIntent = {
      kind: "delete-artifact",
      artifactId: "root",
    };
    const baseline = source.records.captureWriteAdoptionBaseline(intent);
    const proof = readEpicWriteAdoptionProof(structuredClone(baseline));

    if (proof?.kind !== "delete-artifact")
      throw new Error("expected Delete adoption evidence");
    expect(proof).toMatchObject({
      artifact: { id: "root", createdAt: 0 },
      descendants: [
        { artifact: { id: "child", createdAt: 0 }, parentId: "root" },
      ],
    });
    expect(successor.records.validateWriteAdoption(intent, proof)).toBe(true);
  });

  it("rejects malformed structured-clone evidence", () => {
    const { records } = rig();
    const baseline = records.captureWriteAdoptionBaseline({
      kind: "rename-artifact",
      artifactId: "source",
      title: "After",
    });
    expect(baseline).not.toBeNull();
    if (baseline === null) throw new Error("expected a captured baseline");
    if (baseline.kind !== "rename-artifact")
      throw new Error("expected rename evidence");
    expect(readEpicWriteAdoptionProof(structuredClone(baseline))).toEqual(
      baseline,
    );
    expect(readEpicWriteAdoptionProof({ ...baseline, taskId: "" })).toBeNull();
    expect(
      readEpicWriteAdoptionProof({
        ...baseline,
        artifact: { ...baseline.artifact, createdAt: 0 },
      }),
    ).toBeNull();
    expect(readEpicWriteAdoptionProof(null)).toBeNull();
  });
});
