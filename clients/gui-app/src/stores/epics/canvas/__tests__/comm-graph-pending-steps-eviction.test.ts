import { beforeEach, describe, expect, it, vi } from "vitest";
import { epicCanvasKey } from "@/lib/persist";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import {
  isCommGraphTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { COMM_GRAPH_FIRST_POSITION } from "@/lib/comm-graph/held-feed";
import {
  commGraphEpicIdsWithPendingSteps,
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

function resetTimeline(): void {
  useCommGraphTimelineStore.setState(
    useCommGraphTimelineStore.getInitialState(),
    true,
  );
}

const SETTLED_EPICS = Array.from(
  { length: 50 },
  (_unused, index) => `epic-settled-${String(index)}`,
);

/**
 * Counts each time something goes through the tasks of the timeline store, one
 * read of them all per count.
 */
function countReadsOfAllTasks(): () => number {
  let reads = 0;
  const { stateByEpicId } = useCommGraphTimelineStore.getState();
  useCommGraphTimelineStore.setState({
    stateByEpicId: new Proxy(stateByEpicId, {
      ownKeys: (target) => {
        reads += 1;
        return Reflect.ownKeys(target);
      },
    }),
  });
  return () => reads;
}

describe("steps that wait in a communication graph, on a tile close", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    resetTimeline();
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
    resetTimeline();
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

  /** Fifty tasks whose graph has a place, and no step that waits. */
  function settleTasks(): void {
    resetTimeline();
    for (const epicId of SETTLED_EPICS) {
      useCommGraphTimelineStore.getState().jumpToCursor(epicId, CURSOR);
    }
  }

  for (const { waiting, among } of [
    { waiting: [], among: "none of them waiting" },
    { waiting: [EPIC], among: "one other task waiting" },
  ]) {
    it(`cost a camera save no read of the tasks with fifty settled and ${among}`, () => {
      settleTasks();
      for (const epicId of waiting) {
        useCommGraphTimelineStore.getState().takeSteps(epicId, CURSOR, [-2]);
        openInNewTab(makeCommGraphTileRef(epicId));
      }
      const reads = countReadsOfAllTasks();

      saveCamera();
      saveCamera();
      saveCamera();

      expect(reads()).toBe(0);
    });
  }
});

describe("the tasks whose graph has steps that wait", () => {
  const waiting = () => [...commGraphEpicIdsWithPendingSteps()];
  const timeline = () => useCommGraphTimelineStore.getState();

  beforeEach(() => {
    resetTimeline();
    timeline().takeSteps(EPIC, CURSOR, [-2]);
  });

  it("include a task that takes a step which waits", () => {
    expect(waiting()).toEqual([EPIC]);
  });

  for (const { move, settle } of [
    { move: "a jump", settle: () => timeline().jumpToCursor(EPIC, null) },
    { move: "a seek", settle: () => timeline().setCursor(EPIC, null) },
    {
      move: "the last step being taken",
      settle: () => timeline().takeSteps(EPIC, CURSOR, []),
    },
  ]) {
    it(`leave out a task after ${move}`, () => {
      settle();

      expect(waiting()).toEqual([]);
    });
  }

  it("keep a task whose first position gets its own place", () => {
    timeline().takeSteps(EPIC, COMM_GRAPH_FIRST_POSITION, [1]);

    timeline().resolveFirstPosition(EPIC, CURSOR);

    expect(readCommGraphTimelineEpicState(EPIC).cursor).toEqual(CURSOR);
    expect(waiting()).toEqual([EPIC]);
  });
});
