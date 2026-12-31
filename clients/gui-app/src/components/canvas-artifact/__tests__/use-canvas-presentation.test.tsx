import { act, cleanup, render } from "@testing-library/react";
import { useMemo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { useCanvasPresentation } from "../use-canvas-presentation";
import { canvasPageItems } from "../canvas-model";
import { snapshotFromFixture, type CanvasFixtureFile } from "./canvas-fixtures";

const A = "boards/a.html";
const B = "boards/b.html";

const file: CanvasFixtureFile = {
  pages: [{ id: "page-1", name: "Flow" }],
  boards: {
    [A]: { x: 0, y: 0, w: 100, h: 100 },
    [B]: { x: 500, y: 0, w: 100, h: 100 },
  },
  notes: {},
  order: [A, B],
};

/** The slice of `useCanvasPresentation`'s result these tests exercise. */
interface PresentationHarnessResult {
  readonly liveBoards: ReadonlySet<string>;
  readonly activeBoards: ReadonlyMap<string, "visible" | "preload">;
  readonly activeFullscreen: string | null;
  readonly setFullscreen: (path: string | null) => void;
  readonly presentationFullscreen: boolean;
  readonly renderedBoards: readonly string[];
}

// Built once: a fresh snapshot, size or viewport object on every render
// would give `selectLiveBoards` a new reference each time even though
// nothing changed, which the mounts hook reads as a real change and
// re-admits forever (`useCanvasPresentation`'s `useMemo` only short-circuits
// when every dependency keeps its identity, exactly as the real editor's own
// `useState`-held size/viewport do).
const snapshot = snapshotFromFixture(file);
const reordered = snapshotFromFixture({ ...file, order: [B, A] });
const SIZE = { width: 800, height: 600 };
const VIEWPORT = { x: 0, y: 0, zoom: 1 };

function Harness(props: {
  readonly snapshot: CanvasLayoutSnapshot;
  readonly onResult: (result: PresentationHarnessResult) => void;
}) {
  const items = useMemo(
    () => canvasPageItems(props.snapshot, "page-1", null),
    [props.snapshot],
  );
  const result = useCanvasPresentation({
    snapshot: props.snapshot,
    items,
    boardByteLengths: null,
    liveSlotBudget: 2,
    size: SIZE,
    viewport: VIEWPORT,
    settledViewport: VIEWPORT,
    playingBoard: null,
  });
  props.onResult({
    liveBoards: result.liveBoards,
    activeBoards: result.activeBoards,
    activeFullscreen: result.activeFullscreen,
    setFullscreen: result.setFullscreen,
    presentationFullscreen: result.presentation.fullscreen,
    renderedBoards: result.renderedBoards.map(([path]) => path),
  });
  return null;
}

const NOT_YET_RENDERED: PresentationHarnessResult = {
  liveBoards: new Set(),
  activeBoards: new Map(),
  activeFullscreen: null,
  setFullscreen: () => {
    throw new Error("the harness has not rendered yet");
  },
  presentationFullscreen: false,
  renderedBoards: [],
};

function renderHarness(
  tabSelected: boolean,
  paneVisible: boolean,
  initial: CanvasLayoutSnapshot,
) {
  let latest: PresentationHarnessResult = NOT_YET_RENDERED;
  const capture = (result: PresentationHarnessResult): void => {
    latest = result;
  };
  let shown = { tabSelected, paneVisible, snapshot: initial };
  const tree = () => (
    <PaneVisibilityContext.Provider value={shown.paneVisible}>
      <TabBodySelectedContext.Provider value={shown.tabSelected}>
        <Harness snapshot={shown.snapshot} onResult={capture} />
      </TabBodySelectedContext.Provider>
    </PaneVisibilityContext.Provider>
  );
  const view = render(tree());
  const rerender = (next: {
    readonly tabSelected: boolean;
    readonly paneVisible: boolean;
  }): void => {
    shown = { ...shown, ...next };
    view.rerender(tree());
  };
  const showSnapshot = (next: CanvasLayoutSnapshot): void => {
    shown = { ...shown, snapshot: next };
    view.rerender(tree());
  };
  return {
    get current(): PresentationHarnessResult {
      return latest;
    },
    rerender,
    showSnapshot,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useCanvasPresentation mount retention", () => {
  it("preloads an edge board and switches to visible only while it intersects the viewport", () => {
    const outside = {
      ...file,
      boards: { ...file.boards, [B]: { ...file.boards[B], x: SIZE.width } },
    };
    const harness = renderHarness(true, true, snapshotFromFixture(outside));
    const live = harness.current.liveBoards;
    expect(live).toEqual(new Set([A, B]));
    expect(harness.current.activeBoards.get(B)).toBe("preload");
    harness.showSnapshot(
      snapshotFromFixture({
        ...file,
        boards: {
          ...file.boards,
          [B]: { ...file.boards[B], x: SIZE.width - 1 },
        },
      }),
    );
    expect(harness.current.liveBoards).toBe(live);
    expect(harness.current.activeBoards.get(B)).toBe("visible");
    harness.showSnapshot(snapshotFromFixture(outside));
    expect(harness.current.liveBoards).toBe(live);
    expect(harness.current.activeBoards.get(B)).toBe("preload");
  });

  it("retains the live set immediately when its tab is deselected while the pane stays visible", () => {
    const harness = renderHarness(true, true, snapshot);
    expect(harness.current.liveBoards).toEqual(new Set([A, B]));

    harness.rerender({ tabSelected: false, paneVisible: true });

    expect(harness.current.liveBoards).toEqual(new Set([A, B]));
  });

  it("releases the retained set once an unselected tab has been hidden for 180000ms", () => {
    vi.useFakeTimers();
    const harness = renderHarness(true, true, snapshot);
    harness.rerender({ tabSelected: false, paneVisible: true });

    act(() => {
      vi.advanceTimersByTime(180_000);
    });

    expect(harness.current.liveBoards.size).toBe(0);
  });

  it("resumes the live set once the tab is reselected before the retention window expires", () => {
    vi.useFakeTimers();
    const harness = renderHarness(true, true, snapshot);
    harness.rerender({ tabSelected: false, paneVisible: true });

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    harness.rerender({ tabSelected: true, paneVisible: true });

    expect(harness.current.liveBoards).toEqual(new Set([A, B]));
  });

  it("retains the set while the pane itself is hidden too, combining both signals", () => {
    const harness = renderHarness(true, true, snapshot);
    harness.rerender({ tabSelected: true, paneVisible: false });

    expect(harness.current.liveBoards).toEqual(new Set([A, B]));
  });

  it("keeps the frames' places through a reorder until they are released, then stands the boards in reading order", () => {
    vi.useFakeTimers();
    const harness = renderHarness(true, true, snapshot);
    harness.showSnapshot(reordered);
    harness.rerender({ tabSelected: false, paneVisible: true });

    act(() => {
      vi.advanceTimersByTime(179_999);
    });
    expect(harness.current.renderedBoards).toEqual([A, B]);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    harness.rerender({ tabSelected: true, paneVisible: true });

    expect(harness.current.renderedBoards).toEqual([B, A]);
  });
});

describe("useCanvasPresentation fullscreen gating", () => {
  it("does not present fullscreen for a board requested while the tab is not selected", () => {
    const harness = renderHarness(false, true, snapshot);

    act(() => {
      harness.current.setFullscreen(A);
    });

    expect(harness.current.activeFullscreen).toBeNull();
    expect(harness.current.presentationFullscreen).toBe(false);
  });

  it("presents fullscreen once requested while the pane is visible and the tab is selected", () => {
    const harness = renderHarness(true, true, snapshot);

    act(() => {
      harness.current.setFullscreen(A);
    });

    expect(harness.current.activeFullscreen).toBe(A);
    expect(harness.current.presentationFullscreen).toBe(true);
  });

  it("drops a requested fullscreen board once its tab is deselected", () => {
    const harness = renderHarness(true, true, snapshot);
    act(() => {
      harness.current.setFullscreen(A);
    });
    expect(harness.current.activeFullscreen).toBe(A);

    harness.rerender({ tabSelected: false, paneVisible: true });

    expect(harness.current.activeFullscreen).toBeNull();
  });
});
