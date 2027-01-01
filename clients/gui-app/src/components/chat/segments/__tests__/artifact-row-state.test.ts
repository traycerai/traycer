import { describe, expect, it } from "vitest";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { selectArtifactRowState } from "@/components/chat/segments/artifact-row-state";

const STAMP_SHA = "a".repeat(64);
const HEAD_SHA = "b".repeat(64);

const STAMP: ToolCallArtifactStamp = {
  artifactId: "art-1",
  title: "My Artifact",
  manifest: {
    files: {
      "index.html": {
        sha256: STAMP_SHA,
        byteLength: 100,
        mediaType: "text/html",
      },
    },
    capturedAt: 1_000,
  },
  originChatId: "chat-1",
};

const PROJECTION_BASE: ArtifactProjection = {
  id: "art-1",
  kind: "html",
  title: "My Artifact",
  folderName: "my-artifact",
  parentId: null,
  artifactRoomId: null,
  createdAt: 1_000,
  updatedAt: 1_000,
  status: null,
  createdManually: false,
};

const PROJECTION_WITH_HEAD: ArtifactProjection = {
  ...PROJECTION_BASE,
  head: {
    files: {
      "index.html": {
        sha256: HEAD_SHA,
        byteLength: 120,
        mediaType: "text/html",
        status: "published",
      },
    },
    capturedAt: 2_000,
  },
};

describe("selectArtifactRowState", () => {
  it("is deleted when the tombstone is confirmed and the projection is absent", () => {
    expect(selectArtifactRowState(STAMP, null, false, true)).toEqual({
      kind: "deleted",
    });
  });

  it("is deleted when the tombstone is confirmed, even behind a stale retained record", () => {
    // A confirmed delete wins regardless of what the row happens to still be
    // holding from before the tombstone arrived.
    expect(
      selectArtifactRowState(STAMP, PROJECTION_WITH_HEAD, false, true),
    ).toEqual({
      kind: "deleted",
    });
  });

  it("is pending when the projection has not arrived yet and no tombstone confirms a delete", () => {
    expect(selectArtifactRowState(STAMP, null, false, false)).toEqual({
      kind: "pending",
    });
  });

  it("is pending rather than deleted while the record is merely absent so far", () => {
    expect(selectArtifactRowState(STAMP, null, true, false)).toEqual({
      kind: "pending",
    });
  });

  it("is stamped when the projection is live and its stamped object is not missing", () => {
    const result = selectArtifactRowState(STAMP, PROJECTION_BASE, false, false);
    expect(result).toEqual({ kind: "stamped", manifest: STAMP.manifest });
  });

  it("is latest, serving the live head, when the stamped object was evicted and a head exists", () => {
    const result = selectArtifactRowState(
      STAMP,
      PROJECTION_WITH_HEAD,
      true,
      false,
    );
    expect(result).toEqual({
      kind: "latest",
      manifest: PROJECTION_WITH_HEAD.head,
    });
  });

  it("falls back to the stamped manifest when the stamped object is missing but there is no head to show", () => {
    // `stampedObjectMissing` alone is not enough to promise a replacement
    // document; without a head the row has nothing newer to serve.
    const result = selectArtifactRowState(STAMP, PROJECTION_BASE, true, false);
    expect(result).toEqual({ kind: "stamped", manifest: STAMP.manifest });
  });
});
