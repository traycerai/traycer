import { beforeEach, describe, expect, it, vi } from "vitest";
import { epicCanvasKey } from "@/lib/persist";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import {
  isCommGraphTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  readCommGraphTimelineEpicState,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";
import { SPEC_A } from "./canvas-test-fixtures";

// Wrapped, to count the tiles a change of the canvas looks at for a graph.
vi.mock("@/stores/epics/canvas/types", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/epics/canvas/types")>();
  return { ...actual, isCommGraphTileRef: vi.fn(actual.isCommGraphTileRef) };
});

const EPIC = "epic-graph-steps";
const CURSOR = { timestamp: 1_000, hostId: "host-a", id: 1 };

/**
 * Opens `tile` in a new tab of the task, and returns the tab and how to close
 * the tile in it.
 */
function openInNewTab(tile: EpicCanvasTileRef): {
  readonly tabId: string;
  readonly closeTile: () => void;
} {
  const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC, "Graph");
  useEpicCanvasStore.getState().openTileInTab(tabId, tile);
  const closeTile = (): void => {
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
    if (paneId === undefined || paneId === null) throw new Error("no pane");
    useEpicCanvasStore
      .getState()
      .closeCanvasTab(tabId, paneId, tile.instanceId);
  };
  return { tabId, closeTile };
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
    const graph = openInNewTab(makeCommGraphTileRef(EPIC));

    graph.closeTile();

    expect(pendingSteps()).toEqual([]);
    expect(readCommGraphTimelineEpicState(EPIC).cursor).toEqual(CURSOR);
  });

  it("stay when another tile is closed", () => {
    openInNewTab(makeCommGraphTileRef(EPIC));
    const spec = openInNewTab(SPEC_A);

    spec.closeTile();

    expect(pendingSteps()).toEqual([-2]);
  });

  it("stay while another graph of the task is open", () => {
    openInNewTab(makeCommGraphTileRef(EPIC));
    const graph = openInNewTab(makeCommGraphTileRef(EPIC));

    graph.closeTile();

    expect(pendingSteps()).toEqual([-2]);
  });

  it("are dropped with the tab that holds the graph, which keeps its canvas", () => {
    const graph = openInNewTab(makeCommGraphTileRef(EPIC));

    useEpicCanvasStore.getState().closeTab(graph.tabId);

    expect(
      useEpicCanvasStore.getState().canvasByTabId[graph.tabId],
    ).toBeDefined();
    expect(pendingSteps()).toEqual([]);
  });

  it("are dropped with the last graph on screen, whatever a closed tab keeps", () => {
    const hidden = openInNewTab(makeCommGraphTileRef(EPIC));
    const graph = openInNewTab(makeCommGraphTileRef(EPIC));
    useEpicCanvasStore.getState().closeTab(hidden.tabId);
    expect(pendingSteps()).toEqual([-2]);

    graph.closeTile();

    expect(pendingSteps()).toEqual([]);
  });

  it("stay through a switch between two open tabs", () => {
    const graph = openInNewTab(makeCommGraphTileRef(EPIC));
    const spec = openInNewTab(SPEC_A);

    useEpicCanvasStore.getState().setActiveTab(graph.tabId);
    useEpicCanvasStore.getState().setActiveTab(spec.tabId);

    expect(pendingSteps()).toEqual([-2]);
  });

  /** As a camera save does: the canvases are replaced, and no tile changes. */
  function saveCamera(): void {
    vi.mocked(isCommGraphTileRef).mockClear();
    const { canvasByTabId } = useEpicCanvasStore.getState();
    useEpicCanvasStore.setState({ canvasByTabId: { ...canvasByTabId } });
  }

  it("cost a camera save no look at the tiles while there are none", () => {
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    openInNewTab(makeCommGraphTileRef(EPIC));

    saveCamera();

    expect(isCommGraphTileRef).not.toHaveBeenCalled();
  });

  it("have their graph looked for on a camera save", () => {
    openInNewTab(makeCommGraphTileRef(EPIC));

    saveCamera();

    expect(isCommGraphTileRef).toHaveBeenCalled();
    expect(pendingSteps()).toEqual([-2]);
  });
});
