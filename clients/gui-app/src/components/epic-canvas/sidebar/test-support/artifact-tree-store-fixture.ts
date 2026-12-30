/** Feeds the production artifact tree with records from a real lane session. */
import {
  epicArtifactRecordSchema,
  type EpicArtifactRecord,
} from "@traycer/protocol/host/epic/state-subscribe";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneTask,
  NO_LANE_STATE_CHANGES,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
  type OpenStoreForTestOptions,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

export interface SeededArtifact {
  readonly id: string;
  readonly title: string;
  /** `file` entries carry the object a captured file has. */
  readonly kind: "spec" | "ticket" | "file" | "canvas" | "html";
  readonly parentId: string | null;
  /** Set on file artifacts: the path under the artifacts folder. */
  readonly relativePath: string | null;
  /** The panel's default order is newest first, so a larger value sorts higher. */
  readonly updatedAt: number;
}

const seededSessions = new WeakMap<
  OpenedStoreForTest,
  { readonly lanes: LaneSessionDriver; revision: number }
>();

function artifactRecord(
  artifact: SeededArtifact,
  revision: number,
  mediaType: string,
): EpicArtifactRecord {
  const base = {
    ...artifact,
    folderName: artifact.relativePath?.split("/").at(-1) ?? artifact.id,
    relativePath: artifact.relativePath ?? undefined,
    createdAt: 1,
    createdManually: false,
    revision,
  };
  if (artifact.kind === "file") {
    return epicArtifactRecordSchema.parse({
      ...base,
      layout: "file",
      object: {
        sha256: "a".repeat(64),
        byteLength: 12,
        mediaType,
        status: "published",
      },
    });
  }
  if (artifact.kind === "canvas" || artifact.kind === "html") {
    return epicArtifactRecordSchema.parse({
      ...base,
      head: { files: {}, capturedAt: 1 },
    });
  }
  return epicArtifactRecordSchema.parse(
    artifact.kind === "ticket" ? { ...base, status: 0 } : base,
  );
}

/** A record at the top of the tree, or under `parentId`. */
export function seededSpec(
  id: string,
  updatedAt: number,
  parentId: string | null,
): SeededArtifact {
  return {
    id,
    title: `Spec ${id}`,
    kind: "spec",
    parentId,
    relativePath: null,
    updatedAt,
  };
}

/** A captured file with no parent artifact, sitting at `relativePath`. */
export function seededFile(
  id: string,
  relativePath: string,
  updatedAt: number,
  parentId: string | null,
): SeededArtifact {
  return {
    id,
    title: relativePath.split("/").at(-1) ?? relativePath,
    kind: "file",
    parentId,
    relativePath,
    updatedAt,
  };
}

/**
 * Opens a store whose first snapshot holds `artifacts`. `writeCommand` answers
 * the writes the panel makes (`null` for a suite that never writes).
 */
export function openSeededArtifactStore(
  epicId: string,
  artifacts: readonly SeededArtifact[],
  writeCommand: OpenStoreForTestOptions["writeCommand"],
): OpenedStoreForTest {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: lanes.factories,
    writeCommand,
  });
  lanes.serve(
    laneTask({
      title: "Artifact tree",
      artifactRecords: artifacts.map((artifact) =>
        artifactRecord(artifact, 0, "text/plain"),
      ),
    }),
  );
  seededSessions.set(handle, { lanes, revision: 0 });
  return handle;
}

/** A metadata update emitted when the host stamps a body edit. */
export function stampSeededArtifact(
  handle: OpenedStoreForTest,
  artifact: SeededArtifact,
  updatedAt: number,
): void {
  addSeededArtifacts(handle, [{ ...artifact, updatedAt }]);
}

/** A file whose object says it is `mediaType`, whatever its name says. */
export function addSeededFileOfType(
  handle: OpenedStoreForTest,
  file: SeededArtifact,
  mediaType: string,
): void {
  const session = seededSessions.get(handle);
  if (session === undefined) throw new Error("expected a seeded session");
  session.revision += 1;
  session.lanes.deliverStateDelta({
    ...NO_LANE_STATE_CHANGES,
    artifactUpserts: [artifactRecord(file, session.revision, mediaType)],
  });
}

/** Publish created or updated rows through the records lane. */
export function addSeededArtifacts(
  handle: OpenedStoreForTest,
  added: readonly SeededArtifact[],
): void {
  const session = seededSessions.get(handle);
  if (session === undefined) throw new Error("expected a seeded session");
  session.revision += 1;
  session.lanes.deliverStateDelta({
    ...NO_LANE_STATE_CHANGES,
    artifactUpserts: added.map((artifact) =>
      artifactRecord(artifact, session.revision, "text/plain"),
    ),
  });
}
