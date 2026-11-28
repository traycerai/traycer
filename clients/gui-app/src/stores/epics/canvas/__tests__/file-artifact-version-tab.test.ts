import { describe, expect, it } from "vitest";
import type { FileArtifactVersion } from "@traycer/protocol/host/epic/file-artifact-versions";
import {
  openTile,
  updateFileArtifactVersion,
} from "@/stores/epics/canvas/actions";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import {
  parseTileRef,
  serializeTileRef,
} from "@/stores/epics/canvas/tile-schema";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { TEST_HOST_ID } from "./canvas-test-fixtures";

const PINNED: FileArtifactVersion = {
  id: "1".repeat(64),
  versionNumber: 2,
  object: {
    sha256: "a".repeat(64),
    byteLength: 10,
    mediaType: "text/plain",
  },
  capturedAt: 1_000,
};

function tileOf(type: "file" | "html"): EpicArtifactRef {
  return {
    id: "artifact-1",
    instanceId: "inst-1",
    type,
    name: "Notes",
    hostId: TEST_HOST_ID,
  };
}

describe("a file tile's pinned version", () => {
  it("round-trips the pin, so a restart reopens the same version", () => {
    const pinned: EpicArtifactRef = { ...tileOf("file"), fileVersion: PINNED };

    expect(parseTileRef(serializeTileRef(pinned))).toEqual(pinned);
  });

  it.each([
    ["a version number of 0", { ...PINNED, versionNumber: 0 }],
    ["an id that is not a revision id", { ...PINNED, id: "not-a-revision" }],
    ["no object", { ...PINNED, object: undefined }],
  ])(
    "refuses a saved tile whose pin has %s instead of reopening it on Latest",
    (_label, fileVersion) => {
      const saved = serializeTileRef({
        ...tileOf("file"),
        fileVersion: PINNED,
      });
      const damaged = { ...(saved as Record<string, unknown>), fileVersion };

      expect(parseTileRef(damaged)).toBeNull();
    },
  );

  it("restores a tile saved without a pin as Latest", () => {
    const restored = parseTileRef(serializeTileRef(tileOf("file")));

    expect(restored).toEqual(tileOf("file"));
    expect(restored).not.toHaveProperty("fileVersion");
  });

  it("is never put on a tile that is not a file's", () => {
    const state = openTile(createEmptyCanvas(), tileOf("html"), false, null);

    expect(updateFileArtifactVersion(state, "inst-1", PINNED)).toBe(state);
  });

  it("leaves the state untouched when the tile is already on Latest", () => {
    const state = openTile(createEmptyCanvas(), tileOf("file"), false, null);

    expect(updateFileArtifactVersion(state, "inst-1", null)).toBe(state);
  });
});
