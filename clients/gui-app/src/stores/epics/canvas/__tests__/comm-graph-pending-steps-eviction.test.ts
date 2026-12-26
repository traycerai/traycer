import { beforeEach, describe, expect, it } from "vitest";
import { epicCanvasKey } from "@/lib/persist";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  readCommGraphTimelineEpicState,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";
import { SPEC_A } from "./canvas-test-fixtures";

const EPIC = "epic-graph-steps";
const CURSOR = { timestamp: 1_000, hostId: "host-a", id: 1 };

/** Opens `tile` in a new tab of the task, and returns how to close it. */
function openInNewTab(tile: EpicCanvasTileRef): () => void {
  const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC, "Graph");
  useEpicCanvasStore.getState().openTileInTab(tabId, tile);
  return () => {
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
    if (paneId === undefined || paneId === null) throw new Error("no pane");
    useEpicCanvasStore
      .getState()
      .closeCanvasTab(tabId, paneId, tile.instanceId);
  };
}

const pendingSteps = () => readCommGraphTimelineEpicState(EPIC).pendingSteps;

describe("steps that wait in a communication graph, on a tile close", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    useCommGraphTimelineStore.getState().takeSteps(EPIC, CURSOR, [-2]);
  });

  it("are dropped with the task's only graph, and the cursor stays", () => {
    const closeGraph = openInNewTab(makeCommGraphTileRef(EPIC));

    closeGraph();

    expect(pendingSteps()).toEqual([]);
    expect(readCommGraphTimelineEpicState(EPIC).cursor).toEqual(CURSOR);
  });

  it("stay when another tile is closed", () => {
    openInNewTab(makeCommGraphTileRef(EPIC));
    const closeSpec = openInNewTab(SPEC_A);

    closeSpec();

    expect(pendingSteps()).toEqual([-2]);
  });

  it("stay while another graph of the task is open", () => {
    openInNewTab(makeCommGraphTileRef(EPIC));
    const closeGraph = openInNewTab(makeCommGraphTileRef(EPIC));

    closeGraph();

    expect(pendingSteps()).toEqual([-2]);
  });
});
