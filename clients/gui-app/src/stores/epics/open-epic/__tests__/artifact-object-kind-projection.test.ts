import { describe, expect, it, onTestFinished } from "vitest";
import { artifactHeadsEqual } from "@/stores/epics/open-epic/projection-helpers";
import type { ArtifactHead } from "@traycer/protocol/persistence/epic/artifacts";
import { epicArtifactRecordSchema } from "@traycer/protocol/host/epic/state-subscribe";
import { openStoreForTest } from "../test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "../test-support/lane-session-fixture";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const VALID_HEAD: ArtifactHead = {
  files: {
    "index.html": {
      sha256: SHA_A,
      byteLength: 10,
      mediaType: "text/html",
      status: "published",
    },
  },
  capturedAt: 5,
};

it("projects folder paths, loose page heads, canvas heads and file objects from the records lane", () => {
  const epicId = "object-kind-projection";
  const title = "Artifact kinds";
  const permissionRole = "owner";
  const base = {
    title: "Title",
    folderName: "folder",
    parentId: null,
    revision: 1,
    createdAt: 1,
    updatedAt: 2,
    createdManually: true,
  };
  const object = {
    sha256: SHA_B,
    byteLength: 42,
    mediaType: "application/pdf",
    status: "published",
  };
  const artifactRecords = [
    { ...base, id: "spec", kind: "spec", relativePath: "research/site" },
    {
      ...base,
      id: "html",
      kind: "html",
      layout: "file",
      relativePath: "weather.html",
      head: VALID_HEAD,
    },
    { ...base, id: "canvas", kind: "canvas", head: VALID_HEAD },
    { ...base, id: "file", kind: "file", layout: "file", object },
    { ...base, id: "ticket", kind: "ticket", assignee: "", status: 0 },
  ].map((row) => epicArtifactRecordSchema.parse(row));
  const lane = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({ epicId, title, permissionRole }),
    ),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: lane.factories,
    writeCommand: null,
  });
  onTestFinished(() => handle.dispose());
  lane.serve(laneTask({ title, permissionRole, artifactRecords }));

  const artifacts = handle.store.getState().artifacts;
  expect(artifacts.allIds.toSorted()).toEqual([
    "canvas",
    "file",
    "html",
    "spec",
    "ticket",
  ]);
  expect(artifacts.byId).toMatchObject({
    spec: { layout: "folder", relativePath: "research/site" },
    html: { layout: "file", relativePath: "weather.html", head: VALID_HEAD },
    canvas: { layout: "folder", head: VALID_HEAD },
    file: { layout: "file", object },
    ticket: { status: 0 },
  });
});

describe("artifactHeadsEqual", () => {
  const headA: ArtifactHead = VALID_HEAD;

  it("is true for the same reference", () => {
    expect(artifactHeadsEqual(headA, headA)).toBe(true);
  });

  it("is true for both undefined", () => {
    expect(artifactHeadsEqual(undefined, undefined)).toBe(true);
  });

  it("is false when only one side is undefined", () => {
    expect(artifactHeadsEqual(headA, undefined)).toBe(false);
    expect(artifactHeadsEqual(undefined, headA)).toBe(false);
  });

  it("is true for two distinct objects with identical content", () => {
    const headB: ArtifactHead = structuredClone(headA);
    expect(artifactHeadsEqual(headA, headB)).toBe(true);
  });

  it("is false when capturedAt differs", () => {
    const headB: ArtifactHead = { ...headA, capturedAt: headA.capturedAt + 1 };
    expect(artifactHeadsEqual(headA, headB)).toBe(false);
  });

  it("is false when a file's sha256 differs", () => {
    const headB: ArtifactHead = {
      ...headA,
      files: {
        "index.html": { ...headA.files["index.html"], sha256: SHA_B },
      },
    };
    expect(artifactHeadsEqual(headA, headB)).toBe(false);
  });

  it("is false when the file sets have different sizes", () => {
    const headB: ArtifactHead = {
      ...headA,
      files: {
        ...headA.files,
        "styles.css": {
          sha256: SHA_B,
          byteLength: 1,
          mediaType: "text/css",
          status: "published",
        },
      },
    };
    expect(artifactHeadsEqual(headA, headB)).toBe(false);
  });
});
