import { describe, expect, it } from "vitest";
import {
  chatDocumentAtLinkPath,
  chatFileLinkCandidates,
  type ChatFileLinkScope,
} from "@/components/chat/chat-file-link-targets";
import { documentArtifact } from "@/components/courier/__tests__/courier-documents-list-test-data";
import { EPIC_NODE_LABELS } from "@/lib/artifacts/node-display";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-open";

const ONE_ROOT: ChatFileLinkScope = {
  epicId: EPIC_ID,
  hostId: "host-1",
  client: null,
  workspaceRoots: ["/repo"],
};
const TWO_ROOTS: ChatFileLinkScope = {
  ...ONE_ROOT,
  workspaceRoots: ["/repo", "/other"],
};

const ARTIFACTS: ArtifactsSlice = {
  allIds: ["plan", "untitled"],
  byId: {
    plan: documentArtifact("plan", "spec", "Rollout plan"),
    untitled: documentArtifact("untitled", "ticket", ""),
  },
};

function artifactPath(epicId: string, inArtifacts: string): string {
  return `/Users/me/.traycer/epics/${epicId}/artifacts/${inArtifacts}`;
}

describe("chatFileLinkCandidates", () => {
  it.each([
    {
      path: "an absolute path inside a root",
      link: "/repo/src/app.ts",
      scope: TWO_ROOTS,
      files: [
        ["/repo", "src/app.ts"],
        ["/repo", "src/app.ts/index.md"],
      ],
    },
    {
      path: "an absolute path outside every root",
      link: "/elsewhere/notes/todo.md",
      scope: TWO_ROOTS,
      files: [
        ["/elsewhere/notes", "todo.md"],
        ["/elsewhere/notes/todo.md", "index.md"],
      ],
    },
    {
      path: "a relative path with several roots",
      link: "src/app.ts",
      scope: TWO_ROOTS,
      files: [
        ["/repo", "src/app.ts"],
        ["/repo", "src/app.ts/index.md"],
        ["/other", "src/app.ts"],
        ["/other", "src/app.ts/index.md"],
      ],
    },
  ])("lists the files of $path in the click's order", (row) => {
    expect(chatFileLinkCandidates(row.link, row.scope)).toMatchObject(
      row.files.map(([workspacePath, filePath]) => ({
        hostId: "host-1",
        workspacePath,
        filePath,
      })),
    );
  });

  it.each([
    {
      path: "a document of the open task",
      link: artifactPath(EPIC_ID, "plan/index.md"),
      scope: ONE_ROOT,
    },
    {
      path: "a document of another task",
      link: artifactPath("epic-other", "plan/index.md"),
      scope: ONE_ROOT,
    },
    {
      path: "a relative path with no root",
      link: "src/app.ts",
      scope: { ...ONE_ROOT, workspaceRoots: [] },
    },
  ])("names no file for $path", ({ link, scope }) => {
    expect(chatFileLinkCandidates(link, scope)).toEqual([]);
  });
});

describe("chatDocumentAtLinkPath", () => {
  it.each(["plan", "plan/", "plan/index.md"])(
    "names a document of the open task by %s",
    (inArtifacts) => {
      expect(
        chatDocumentAtLinkPath(
          artifactPath(EPIC_ID, inArtifacts),
          ONE_ROOT,
          ARTIFACTS,
        ),
      ).toEqual({
        id: "plan",
        type: "spec",
        name: "Rollout plan",
        hostId: "host-1",
      });
    },
  );

  it("names an untitled document after its kind", () => {
    expect(
      chatDocumentAtLinkPath(
        artifactPath(EPIC_ID, "untitled/index.md"),
        ONE_ROOT,
        ARTIFACTS,
      ),
    ).toMatchObject({ name: EPIC_NODE_LABELS.ticket });
  });

  it.each([
    {
      target: "a document of another task",
      // The open task lists a document at the same place in its own folder.
      link: artifactPath("epic-other", "plan/index.md"),
    },
    {
      target: "a document the task does not list",
      link: artifactPath(EPIC_ID, "missing/index.md"),
    },
  ])("names nothing for $target", ({ link }) => {
    expect(chatDocumentAtLinkPath(link, ONE_ROOT, ARTIFACTS)).toBeNull();
  });
});
