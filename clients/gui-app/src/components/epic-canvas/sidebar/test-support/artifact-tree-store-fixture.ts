/**
 * A real open-task store seeded with artifact records, for the suites and the
 * browser fixture that mount the production `ArtifactTreePanelBody`.
 *
 * The store, the projector and the panel are the real ones; only the stream is
 * a stub that hands the store one snapshot. A record is a Y.Map entry, so
 * `parentId` and `relativePath` reach the tree exactly as the host writes them.
 */
import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
  type OpenStoreForTestOptions,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

export interface SeededArtifact {
  readonly id: string;
  readonly title: string;
  /** `file` entries carry the object a captured file has; the rest are specs. */
  readonly kind: "spec" | "ticket" | "file";
  readonly parentId: string | null;
  /** Set on file artifacts: the path under the artifacts folder. */
  readonly relativePath: string | null;
  /** The panel's default order is newest first, so a larger value sorts higher. */
  readonly updatedAt: number;
}

function snapshotMeta(epicId: string): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: epicId,
      title: "Artifact tree",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "user",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
}

function artifactEntry(artifact: SeededArtifact): Y.Map<unknown> {
  const entry = new Y.Map<unknown>();
  entry.set("id", artifact.id);
  entry.set("kind", artifact.kind);
  entry.set("title", artifact.title);
  entry.set("parentId", artifact.parentId);
  entry.set("createdAt", 1);
  entry.set("updatedAt", artifact.updatedAt);
  if (artifact.relativePath !== null) {
    entry.set("relativePath", artifact.relativePath);
  }
  if (artifact.kind === "file") {
    entry.set("layout", "file");
    entry.set("object", {
      sha256: "a".repeat(64),
      byteLength: 12,
      mediaType: "text/plain",
      status: "published",
    });
  }
  return entry;
}

function seedUpdate(artifacts: readonly SeededArtifact[]): Uint8Array {
  const donor = new Y.Doc();
  const epic = donor.getMap<unknown>("epic");
  const map = new Y.Map<unknown>();
  epic.set("artifacts", map);
  for (const artifact of artifacts)
    map.set(artifact.id, artifactEntry(artifact));
  return Y.encodeStateAsUpdate(donor);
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
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: { streamClientFactory: factory, laneSelection: null },
    writeCommand,
  });
  if (captured.value === null) throw new Error("factory not invoked");
  captured.value.onSnapshot(snapshotMeta(epicId), seedUpdate(artifacts));
  return handle;
}

/**
 * A write that only moves `updatedAt`, as the host stamps it on a body edit:
 * the record is replaced whole, because a top-level set on the artifacts map is
 * what reaches the projection.
 */
export function stampSeededArtifact(
  handle: OpenedStoreForTest,
  artifact: SeededArtifact,
  updatedAt: number,
): void {
  const artifacts = handle.doc.getMap<unknown>("epic").get("artifacts");
  if (!(artifacts instanceof Y.Map)) {
    throw new Error("the seeded doc has no artifacts map");
  }
  handle.doc.transact(() => {
    artifacts.set(artifact.id, artifactEntry({ ...artifact, updatedAt }));
  });
}

/** Adds records to the open store, as other writers' creates arrive. */
export function addSeededArtifacts(
  handle: OpenedStoreForTest,
  added: readonly SeededArtifact[],
): void {
  const artifacts = handle.doc.getMap<unknown>("epic").get("artifacts");
  if (!(artifacts instanceof Y.Map)) {
    throw new Error("the seeded doc has no artifacts map");
  }
  handle.doc.transact(() => {
    for (const artifact of added)
      artifacts.set(artifact.id, artifactEntry(artifact));
  });
}
