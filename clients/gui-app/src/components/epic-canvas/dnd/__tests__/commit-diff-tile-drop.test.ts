import { beforeEach, describe, expect, it, vi } from "vitest";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  BROWSER_TILE_DND_TYPE,
  DIFF_TILE_DND_TYPE,
  readEpicCanvasDragSourceData,
  WORKSPACE_FILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  commitHeaderStripDrop,
  commitResolvedCanvasDrop,
} from "@/components/epic-canvas/dnd/root-dnd-commits";
import { workspaceFileRefFromTreePath } from "@/components/epic-canvas/workspace-file/workspace-file-ref";
import { takePersonTileOpening } from "@/lib/browser-view/tiles/person-tile-opening";
import { makeSnapshotCumulativeDiffTile } from "@/lib/chat/snapshot-diff-tile";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasTileRef,
  EpicNodeRef,
  SnapshotDiffTileRef,
} from "@/stores/epics/canvas/types";

const EPIC_ID = "epic-diff-drop";

const CHAT_TILE: EpicNodeRef = {
  id: "chat-1",
  instanceId: "chat-instance",
  type: "chat",
  name: "Chat",
  hostId: "host-1",
};

const SPEC_TILE: EpicNodeRef = {
  id: "spec-1",
  instanceId: "spec-instance",
  type: "spec",
  name: "Spec",
  hostId: "host-1",
};

/** A new instance of one changed file's diff, as each render of a chat row mints. */
function changedFileDiff(): SnapshotDiffTileRef {
  return makeSnapshotCumulativeDiffTile({
    hostId: "host-1",
    chatId: CHAT_TILE.id,
    filePath: "/repo/src/app.ts",
  });
}

function canvasFor(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`canvas missing for ${tabId}`);
  return canvas;
}

/** `left` in one pane and `right` in a second one beside it, which is in front. */
function openSideBySide(left: EpicCanvasTileRef, right: EpicCanvasTileRef) {
  const canvasStore = useEpicCanvasStore.getState();
  const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
  canvasStore.openTileInTab(tabId, left);
  canvasStore.splitPaneWithNode(
    tabId,
    collectPanes(canvasFor(tabId).root)[0].id,
    "right",
    right,
  );
  const [leftPane, rightPane] = collectPanes(canvasFor(tabId).root);
  return { tabId, leftPaneId: leftPane.id, rightPaneId: rightPane.id };
}

function readDrag(payload: unknown) {
  const source = readEpicCanvasDragSourceData(payload);
  if (source === null) throw new Error("the drag payload was refused");
  return source;
}

function diffDrag(viewTabId: string, tile: SnapshotDiffTileRef) {
  return readDrag({
    kind: DIFF_TILE_DND_TYPE,
    epicId: EPIC_ID,
    viewTabId,
    tile,
  });
}

function fileDrag(viewTabId: string) {
  return readDrag({
    kind: WORKSPACE_FILE_DND_TYPE,
    epicId: EPIC_ID,
    viewTabId,
    ref: workspaceFileRefFromTreePath(
      "host-1",
      "/repo",
      "src/app.ts",
      "app.ts",
    ),
  });
}

/** What an "Open browser" row carries. */
function browserDrag(viewTabId: string) {
  return readDrag({
    kind: BROWSER_TILE_DND_TYPE,
    epicId: EPIC_ID,
    viewTabId,
    tile: makeBrowserSessionTileRef({
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    }),
  });
}

/** Drops `source` in the middle of `paneId`, which holds one tab. */
function dropOnPane(
  tabId: string,
  paneId: string,
  source: EpicCanvasDragSourceData,
) {
  const navigateNested = vi.fn<NavigateNestedFocus>(
    (_epicId, _tabId, prepare) => prepare(),
  );
  const committed = commitResolvedCanvasDrop(
    {
      source,
      target: {
        kind: "artifact-tab-group-body",
        viewTabId: tabId,
        groupId: paneId,
        tabCount: 1,
      },
      preview: {
        kind: "artifact-tab-group-body",
        groupId: paneId,
        position: "center",
      },
    },
    navigateNested,
  );
  expect(committed).toBe(true);
  return navigateNested;
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("dropping a changed file's diff", () => {
  it("opens it in the pane it is dropped on", () => {
    const { tabId, leftPaneId } = openSideBySide(CHAT_TILE, SPEC_TILE);
    const dragged = changedFileDiff();

    dropOnPane(tabId, leftPaneId, diffDrag(tabId, dragged));

    const canvas = canvasFor(tabId);
    expect(
      collectPanes(canvas.root).map((pane) =>
        pane.tabInstanceIds.map(
          (instanceId) => canvas.tilesByInstanceId[instanceId]?.id,
        ),
      ),
    ).toEqual([[CHAT_TILE.id, dragged.id], [SPEC_TILE.id]]);
  });

  it("moves the one already open to the drop pane and brings it to the front", () => {
    const open = changedFileDiff();
    const { tabId, rightPaneId } = openSideBySide(open, CHAT_TILE);

    const navigateNested = dropOnPane(
      tabId,
      rightPaneId,
      diffDrag(tabId, changedFileDiff()),
    );

    // This target writes the route. With none, the route stays on the chat,
    // which comes back in front of the moved tab.
    expect(navigateNested).toHaveLastReturnedWith({
      paneId: rightPaneId,
      tileInstanceId: open.instanceId,
    });
    expect(
      collectPanes(canvasFor(tabId).root).map((pane) => pane.tabInstanceIds),
    ).toEqual([[CHAT_TILE.instanceId, open.instanceId]]);
  });
});

describe("dropping a browser tab's row", () => {
  it("is the person opening that tab, when it is open already too", () => {
    const { tabId, leftPaneId, rightPaneId } = openSideBySide(
      CHAT_TILE,
      SPEC_TILE,
    );
    const openings = [leftPaneId, rightPaneId].map((paneId) => {
      dropOnPane(tabId, paneId, browserDrag(tabId));
      const instanceId = collectPanes(canvasFor(tabId).root)
        .find((pane) => pane.id === paneId)
        ?.tabInstanceIds.at(-1);
      if (instanceId === undefined) throw new Error("the drop placed no tile");
      return { instanceId, opened: takePersonTileOpening(instanceId) };
    });

    expect(openings.map(({ opened }) => opened)).toEqual([true, true]);
    expect(openings[1].instanceId).toBe(openings[0].instanceId);
  });

  it("is the person opening that tab when it lands on the header tab strip", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");

    const opened = commitHeaderStripDrop(browserDrag(tabId), 1);

    if (opened === null) throw new Error("the header strip refused the drop");
    const [instanceId] = Object.keys(canvasFor(opened.tabId).tilesByInstanceId);
    expect(takePersonTileOpening(instanceId)).toBe(true);
  });
});

describe("dropping one payload on the header tab strip twice", () => {
  it.each([
    {
      what: "a changed file's diff",
      dragOf: (viewTabId: string) => diffDrag(viewTabId, changedFileDiff()),
    },
    { what: "a file", dragOf: fileDrag },
    { what: "a browser", dragOf: browserDrag },
  ])("gives each header tab its own instance of $what", ({ dragOf }) => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
    // One payload for both drops, as a control that stays mounted carries.
    const source = dragOf(tabId);

    const instanceIds = [1, 2].flatMap((insertIndex) => {
      const opened = commitHeaderStripDrop(source, insertIndex);
      if (opened === null) throw new Error("the header strip refused the drop");
      return Object.keys(canvasFor(opened.tabId).tilesByInstanceId);
    });

    expect(instanceIds).toHaveLength(2);
    expect(instanceIds[0]).not.toBe(instanceIds[1]);
  });
});

describe("dropping on the assistant's screen", () => {
  beforeEach(() => {
    useAuthStore.setState({
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    return () => useAuthStore.setState({ contextMetadata: null });
  });

  it("adds no tile to its canvas", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(
      assistantTaskIdFor("user-1"),
      "Tracy",
    );
    canvasStore.openTileInTab(tabId, CHAT_TILE);
    const before = canvasFor(tabId);
    const paneId = collectPanes(before.root)[0].id;
    const navigateNested = vi.fn<NavigateNestedFocus>(
      (_epicId, _tabId, prepare) => prepare(),
    );

    const committed = commitResolvedCanvasDrop(
      {
        source: diffDrag(tabId, changedFileDiff()),
        target: {
          kind: "artifact-tab-group-body",
          viewTabId: tabId,
          groupId: paneId,
          tabCount: 1,
        },
        preview: {
          kind: "artifact-tab-group-body",
          groupId: paneId,
          position: "center",
        },
      },
      navigateNested,
    );

    expect(committed).toBe(false);
    expect(canvasFor(tabId)).toBe(before);
  });
});
