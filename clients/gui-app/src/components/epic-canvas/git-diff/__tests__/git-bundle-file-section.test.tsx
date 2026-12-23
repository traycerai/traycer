import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { GitChangedFile } from "@traycer/protocol/host";
import { nestedFocusBoundaryMock } from "@/__tests__/nested-focus-boundary-mock";
import {
  WORKSPACE_FILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { DEFAULT_DIFF_VIEWER_PREFERENCES } from "@/lib/diff/diff-viewer-preferences";
import { makeGitBundleDiffTile } from "@/lib/git/git-diff-tile";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { BundleFileSection } from "../git-bundle-file-section";
import type { GitBundleDiffTileRef } from "../git-diff-tile-shared";

const FILE: GitChangedFile = {
  path: "src/app.ts",
  previousPath: null,
  status: "modified",
  stage: "unstaged",
  insertions: 1_001,
  deletions: 0,
  isBinary: false,
  sizeBytes: 1_024,
  stagedOid: null,
  worktreeOid: "worktree-1",
};

function bundleNode(): GitBundleDiffTileRef {
  const node = makeGitBundleDiffTile({
    hostId: "host-1",
    runningDir: "/repo",
    bundleGroup: "changes",
    repositoryContext: null,
  });
  if (node.diff.kind !== "bundle") throw new Error("expected bundle node");
  return { ...node, diff: node.diff };
}

const NODE = bundleNode();

let epicSessionHandle: OpenedStoreForTest;

describe("<BundleFileSection />", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    nestedFocusBoundaryMock.navigateNested.mockClear();
    epicSessionHandle = openStoreForTest({
      epicId: "epic-1",
      userId: null,
      factories: silentLaneFactories(),
      // Explicit: `null` means this suite never writes, so a write in
      // one that said so fails rather than resolving quietly.
      writeCommand: null,
    });
  });

  afterEach(() => {
    cleanup();
    epicSessionHandle.dispose();
  });

  it("opens the source file rather than another diff tile", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");

    render(
      <EpicSessionContext.Provider value={epicSessionHandle}>
        <BundleFileSection
          node={NODE}
          viewTabId={tabId}
          file={FILE}
          headSha="head-1"
          diffViewerPreferences={DEFAULT_DIFF_VIEWER_PREFERENCES}
          isActive
        />
      </EpicSessionContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "File" }));

    expect(nestedFocusBoundaryMock.navigateNested).toHaveBeenCalledWith(
      "epic-1",
      tabId,
      expect.any(Function),
      "user",
    );
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas?.root?.kind !== "pane") throw new Error("expected pane");
    const activeTileId = canvas.root.activeTabId;
    if (activeTileId === null) throw new Error("expected active tile");
    const tile = canvas.tilesByInstanceId[activeTileId];
    expect(tile).toEqual(
      expect.objectContaining({
        type: "workspace-file",
        name: "app.ts",
        hostId: "host-1",
        workspacePath: "/repo",
        filePath: "src/app.ts",
      }),
    );
  });

  it("drags the File button as the workspace file its click opens, leaving the section open", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    useEpicCanvasStore.getState().openTileInTab(tabId, NODE);
    const openTiles = () =>
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      );
    const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
    render(
      <DragSurface onDrag={onDrag}>
        <EpicSessionContext.Provider value={epicSessionHandle}>
          <BundleFileSection
            node={NODE}
            viewTabId={tabId}
            file={FILE}
            headSha="head-1"
            diffViewerPreferences={DEFAULT_DIFF_VIEWER_PREFERENCES}
            isActive
          />
        </EpicSessionContext.Provider>
      </DragSurface>,
    );
    const button = screen.getByRole("button", { name: "File" });

    dragWithMouse(button, button);
    expect(openTiles()).toHaveLength(1);
    fireEvent.click(button);

    const opened = openTiles().find((tile) => tile?.type === "workspace-file");
    // Opening mints the tab's own instance id, so only that may differ.
    const anyInstanceId: unknown = expect.any(String);
    expect(onDrag.mock.calls).toEqual([
      [
        {
          kind: WORKSPACE_FILE_DND_TYPE,
          epicId: "epic-1",
          viewTabId: tabId,
          ref: { ...opened, instanceId: anyInstanceId },
        },
      ],
    ]);
    expect(openTiles().find((tile) => tile?.id === NODE.id)).toMatchObject({
      view: { collapsedFilePaths: [] },
    });
  });
});
