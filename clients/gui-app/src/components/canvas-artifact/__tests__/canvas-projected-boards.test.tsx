/**
 * A canvas on a task that reads its own artifacts keeps drawing its boards
 * from the projected head, mounted at the projected folder and read through
 * the tab's host.
 */
import { cleanup, render, screen } from "@testing-library/react";
import * as Y from "yjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

const SHA = "a".repeat(64);

const mocks = vi.hoisted(() => ({
  sourceForBoard: null as ((path: string) => SandboxSource | null) | null,
  tabHostRequests: [] as Array<{
    readonly method: string;
    readonly params: unknown;
  }>,
}));

vi.mock("@/hooks/host/use-host-records-hub", () => ({
  useHostRecordsHubQuery: () => ({
    data: { recordsHub: false },
    isError: false,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    requestWithSignal: (method: string, params: unknown) => {
      mocks.tabHostRequests.push({ method, params });
      return Promise.resolve({ kind: "unavailable", reason: "missing" });
    },
  }),
}));
vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifactFragment: () => ({ doc: LAYOUT_DOC }),
  useEpicArtifactBodyAwareness: () => null,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));
vi.mock("@/lib/artifacts/use-stable-outside-reference-resolver", () => ({
  useStableOutsideReferenceResolver: () => () => null,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (selector: (state: { artifacts: ArtifactsSlice }) => unknown) =>
    selector({ artifacts: PROJECTED }),
}));
vi.mock("../canvas-artifact-editor", () => ({
  CanvasArtifactEditor: (props: {
    readonly sourceForBoard: (path: string) => SandboxSource | null;
  }) => {
    mocks.sourceForBoard = props.sourceForBoard;
    return <div data-testid="canvas-editor" />;
  },
}));

import { CanvasArtifactSurface } from "../canvas-artifact-surface";

const LAYOUT_DOC = new Y.Doc();

const PLAN: ArtifactProjection = {
  id: "plan",
  kind: "spec",
  title: "Plan",
  folderName: "plan",
  parentId: null,
  artifactRoomId: null,
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: true,
};

const CANVAS: ArtifactProjection = {
  id: "board",
  kind: "canvas",
  title: "Flow",
  folderName: "flow",
  parentId: "plan",
  artifactRoomId: null,
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: true,
  head: {
    files: {
      "boards/a.html": {
        sha256: SHA,
        byteLength: 12,
        mediaType: "text/html",
        status: "published",
      },
    },
    capturedAt: 1,
  },
};

const PROJECTED: ArtifactsSlice = {
  byId: { plan: PLAN, board: CANVAS },
  allIds: ["plan", "board"],
};

afterEach(() => {
  cleanup();
  mocks.sourceForBoard = null;
  mocks.tabHostRequests = [];
});

describe("CanvasArtifactSurface on a task that reads its own artifacts", () => {
  it("mounts a board from the projected head at the projected folder and reads it through the tab's host", async () => {
    render(
      <TabHostContext value="host-1">
        <CanvasArtifactSurface
          epicId="epic-1"
          artifactId="board"
          artifact={CANVAS}
        />
      </TabHostContext>,
    );
    await screen.findByTestId("canvas-editor");

    const source = mocks.sourceForBoard?.("boards/a.html");
    if (source?.kind !== "artifact") throw new Error("Expected a source.");
    expect(source.canvas).toBe(true);
    expect(source.treePath).toBe("plan/flow");
    expect(source.manifest).toBe(CANVAS.head);
    await source.readSpan(SHA, 0, 8, new AbortController().signal);

    expect(mocks.tabHostRequests).toEqual([
      {
        method: "epic.readArtifactObject",
        params: {
          epicId: "epic-1",
          sha256: SHA,
          want: { kind: "range", offset: 0, length: 8 },
        },
      },
    ]);
  });
});
