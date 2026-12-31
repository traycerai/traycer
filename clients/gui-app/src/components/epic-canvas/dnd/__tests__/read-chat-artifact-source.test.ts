import { describe, expect, it } from "vitest";
import {
  CHAT_ARTIFACT_DND_TYPE,
  readEpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { htmlVersionCapturedAt } from "./html-version-selection";

const WELL_FORMED = {
  kind: CHAT_ARTIFACT_DND_TYPE,
  epicId: "epic-1",
  viewTabId: "tab-1",
  artifact: {
    id: "artifact-1",
    type: "review",
    name: "Consolidated Code Review",
    hostId: "host-1",
  },
} as const;

describe("readChatArtifactSource (via readEpicCanvasDragSourceData)", () => {
  it("round-trips a well-formed payload to the typed source", () => {
    expect(readEpicCanvasDragSourceData(WELL_FORMED)).toEqual({
      kind: CHAT_ARTIFACT_DND_TYPE,
      epicId: "epic-1",
      viewTabId: "tab-1",
      artifact: {
        id: "artifact-1",
        type: "review",
        name: "Consolidated Code Review",
        hostId: "host-1",
      },
    });
  });

  it.each([
    ["an older version", htmlVersionCapturedAt(1_000)],
    ["Latest", null],
  ])("keeps %s as the version the source shows", (_label, shownHtmlVersion) => {
    const payload = {
      ...WELL_FORMED,
      artifact: { ...WELL_FORMED.artifact, type: "html", shownHtmlVersion },
    };

    expect(readEpicCanvasDragSourceData(payload)).toEqual(payload);
  });

  it("refuses a damaged shown version rather than reading it as Latest", () => {
    expect(
      readEpicCanvasDragSourceData({
        ...WELL_FORMED,
        artifact: {
          ...WELL_FORMED.artifact,
          type: "html",
          shownHtmlVersion: {
            ...htmlVersionCapturedAt(1_000),
            entryPath: "missing.html",
          },
        },
      }),
    ).toBeNull();
  });

  it("accepts every record-backed artifact kind", () => {
    for (const type of ["spec", "ticket", "story", "review"] as const) {
      const source = readEpicCanvasDragSourceData({
        ...WELL_FORMED,
        artifact: { ...WELL_FORMED.artifact, type },
      });
      expect(source).not.toBeNull();
      expect(source?.kind).toBe(CHAT_ARTIFACT_DND_TYPE);
    }
  });

  it("returns null when epicId is missing or empty", () => {
    expect(
      readEpicCanvasDragSourceData({ ...WELL_FORMED, epicId: "" }),
    ).toBeNull();
    const { epicId: _omitted, ...withoutEpicId } = WELL_FORMED;
    expect(readEpicCanvasDragSourceData(withoutEpicId)).toBeNull();
  });

  it("returns null when viewTabId is missing or empty", () => {
    expect(
      readEpicCanvasDragSourceData({ ...WELL_FORMED, viewTabId: "" }),
    ).toBeNull();
    const { viewTabId: _omitted, ...withoutViewTabId } = WELL_FORMED;
    expect(readEpicCanvasDragSourceData(withoutViewTabId)).toBeNull();
  });

  it("returns null when artifact.id is empty", () => {
    expect(
      readEpicCanvasDragSourceData({
        ...WELL_FORMED,
        artifact: { ...WELL_FORMED.artifact, id: "" },
      }),
    ).toBeNull();
  });

  it("returns null when artifact.name is empty", () => {
    expect(
      readEpicCanvasDragSourceData({
        ...WELL_FORMED,
        artifact: { ...WELL_FORMED.artifact, name: "" },
      }),
    ).toBeNull();
  });

  it("returns null when artifact.hostId is empty", () => {
    expect(
      readEpicCanvasDragSourceData({
        ...WELL_FORMED,
        artifact: { ...WELL_FORMED.artifact, hostId: "" },
      }),
    ).toBeNull();
  });

  it("returns null for an unknown artifact.type", () => {
    expect(
      readEpicCanvasDragSourceData({
        ...WELL_FORMED,
        artifact: { ...WELL_FORMED.artifact, type: "workspace" },
      }),
    ).toBeNull();
  });

  it("rejects a chat drag", () => {
    expect(
      readEpicCanvasDragSourceData({
        ...WELL_FORMED,
        artifact: { ...WELL_FORMED.artifact, type: "chat" },
      }),
    ).toBeNull();
  });

  it("returns null when artifact is missing", () => {
    const { artifact: _omitted, ...withoutArtifact } = WELL_FORMED;
    expect(readEpicCanvasDragSourceData(withoutArtifact)).toBeNull();
  });
});
