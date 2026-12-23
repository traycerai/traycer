import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHAT_ARTIFACT_DND_TYPE,
  readEpicCanvasDragSourceData,
  type EpicCanvasChatArtifactDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { commitResolvedCanvasDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { htmlVersionCapturedAt } from "./html-version-selection";

const EPIC_ID = "epic-artifact-drop";

const PINNED_BY_READER = htmlVersionCapturedAt(1_000);
const SHOWN_ON_CARD = htmlVersionCapturedAt(2_000);

const OPEN_ARTIFACT: EpicNodeRef = {
  id: "artifact-1",
  instanceId: "open-artifact-instance",
  type: "html",
  name: "Report",
  hostId: "host-1",
  htmlVersion: PINNED_BY_READER,
};

const CHAT_TILE: EpicNodeRef = {
  id: "chat-1",
  instanceId: "chat-instance",
  type: "chat",
  name: "Chat",
  hostId: "host-1",
};

/**
 * The open artifact dragged from a source outside the canvas. It goes through
 * the payload reader, as a live drag does, so a source that names no version
 * stays distinct from one that shows Latest.
 */
function artifactDrag(
  viewTabId: string,
  shown: Pick<EpicCanvasChatArtifactDragData["artifact"], "shownHtmlVersion">,
) {
  const source = readEpicCanvasDragSourceData({
    kind: CHAT_ARTIFACT_DND_TYPE,
    epicId: EPIC_ID,
    viewTabId,
    artifact: {
      id: OPEN_ARTIFACT.id,
      type: OPEN_ARTIFACT.type,
      name: OPEN_ARTIFACT.name,
      hostId: OPEN_ARTIFACT.hostId,
      ...shown,
    },
  });
  if (source === null) throw new Error("the drag payload was refused");
  return source;
}

function canvasFor(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`canvas missing for ${tabId}`);
  return canvas;
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("dropping an artifact that is already open", () => {
  it.each([
    {
      outcome: "switches it to the older version the source shows",
      shown: { shownHtmlVersion: SHOWN_ON_CARD },
      versionAfter: SHOWN_ON_CARD,
    },
    {
      outcome: "returns it to Latest for a source showing Latest",
      shown: { shownHtmlVersion: null },
      versionAfter: undefined,
    },
    {
      outcome: "keeps its version for a source that shows none",
      shown: {},
      versionAfter: PINNED_BY_READER,
    },
  ])(
    "brings the open tab to the drop pane and $outcome",
    ({ shown, versionAfter }) => {
      // The artifact is open in one pane, and the chat it is dragged out of is
      // in front in the other.
      const canvasStore = useEpicCanvasStore.getState();
      const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
      canvasStore.openTileInTab(tabId, OPEN_ARTIFACT);
      canvasStore.splitPaneWithNode(
        tabId,
        collectPanes(canvasFor(tabId).root)[0].id,
        "right",
        CHAT_TILE,
      );
      const chatPaneId = collectPanes(canvasFor(tabId).root)[1].id;
      const navigateNested = vi.fn<NavigateNestedFocus>(
        (_epicId, _tabId, prepare) => prepare(),
      );

      const committed = commitResolvedCanvasDrop(
        {
          source: artifactDrag(tabId, shown),
          target: {
            kind: "artifact-tab-group-body",
            viewTabId: tabId,
            groupId: chatPaneId,
            tabCount: 1,
          },
          preview: {
            kind: "artifact-tab-group-body",
            groupId: chatPaneId,
            position: "center",
          },
        },
        navigateNested,
      );

      expect(committed).toBe(true);
      // This target writes the route. With none, the route stays on the chat,
      // which comes back in front of the moved tab.
      expect(navigateNested).toHaveLastReturnedWith({
        paneId: chatPaneId,
        tileInstanceId: OPEN_ARTIFACT.instanceId,
      });
      const canvas = canvasFor(tabId);
      expect(
        collectPanes(canvas.root).map((pane) => pane.tabInstanceIds),
      ).toEqual([[CHAT_TILE.instanceId, OPEN_ARTIFACT.instanceId]]);
      expect(canvas.tilesByInstanceId[OPEN_ARTIFACT.instanceId]).toEqual({
        ...OPEN_ARTIFACT,
        htmlVersion: versionAfter,
      });
    },
  );
});
