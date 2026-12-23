import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useDesktopRailFold } from "@/hooks/ui/use-desktop-rail-fold";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { TileLayoutNode, TilePane } from "@/stores/epics/canvas/types";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useRailFoldStore } from "@/stores/layout/rail-fold-store";
import {
  sideStripCollapsedAtRest,
  useSideTabStripStore,
} from "@/stores/layout/side-tab-strip-store";
import type { StripItem } from "@/stores/tabs/layout";

function pane(id: string): TilePane {
  return {
    kind: "pane",
    id,
    tabInstanceIds: [],
    activeTabId: null,
    previewTabId: null,
    activationHistory: [],
  };
}

function canvas(root: TileLayoutNode) {
  return {
    root,
    activePaneId: null,
    tilesByInstanceId: {},
    sizesByGroupId: {},
  };
}

function epicItem(id: string): StripItem {
  return { kind: "tab", id: `item-${id}`, ref: { kind: "epic", id } };
}

// At 960 with a 240 strip and a 280 panel, `split` needs both rails folded.
// Beside the folded strip `single` has room for its panel open.
const SPLIT_TASK = epicItem("split");
const SINGLE_TASK = epicItem("single");

let rowPx = 0;
let notifyResize: () => void = () => {};
let column: HTMLElement;
let host: HTMLElement;

function resize(width: number): void {
  rowPx = width;
  act(() => {
    notifyResize();
  });
}

function mount(width: number, item: StripItem | null) {
  rowPx = width;
  const ref = { current: host };
  return renderHook(
    (props: { item: StripItem | null }) => {
      useDesktopRailFold(ref, props.item);
    },
    { initialProps: { item } },
  );
}

function panelDrawnCollapsed(tabId: string): boolean {
  return useLeftPanelStore.getState().isMainCollapsed(tabId);
}

function saved() {
  const { collapsed, widthPx } = useSideTabStripStore.getState();
  const { mainCollapsedByTabId, sidebarWidthPx } = useLeftPanelStore.getState();
  return {
    collapsed,
    widthPx,
    mainCollapsedByTabId,
    sidebarWidthPx,
    storage: { ...window.localStorage },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.style.fontSize = "16px";
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        notifyResize = callback;
      }
      observe(): void {}
      disconnect(): void {}
    },
  );
  column = document.createElement("div");
  column.dataset.layoutColumn = "";
  Object.defineProperty(column, "clientWidth", { get: () => rowPx });
  const strip = document.createElement("div");
  strip.dataset.testid = "side-tab-strip";
  strip.dataset.collapsed = "false";
  host = document.createElement("div");
  column.append(strip, host);
  document.body.append(column);

  useLayoutStore.setState((state) => ({
    arrangement: { ...state.arrangement, tabStripPlacement: "left" },
  }));
  useLeftPanelStore.setState({ mainCollapsedByTabId: {}, sidebarWidthPx: 280 });
  useSideTabStripStore.setState({ widthPx: 240, collapsed: false });
  useRailFoldStore.setState({ strip: null, panels: {} });
  useEpicCanvasStore.setState({
    canvasByTabId: {
      split: canvas({
        kind: "group",
        id: "g",
        direction: "horizontal",
        children: [pane("l"), pane("r")],
      }),
      single: canvas(pane("p")),
    },
  });
});

afterEach(() => {
  // A hook left mounted would keep fitting the next test's window.
  cleanup();
  column.remove();
  vi.unstubAllGlobals();
});

describe("folding by measurement", () => {
  it("folds and unfolds both rails without touching what the person saved", () => {
    const before = saved();
    mount(960, SPLIT_TASK);

    expect(sideStripCollapsedAtRest()).toBe(true);
    expect(panelDrawnCollapsed("split")).toBe(true);
    expect(saved()).toEqual(before);

    resize(1440);

    expect(sideStripCollapsedAtRest()).toBe(false);
    expect(panelDrawnCollapsed("split")).toBe(false);
    expect(saved()).toEqual(before);
  });

  it("keeps its folds while the window measures nothing", () => {
    mount(960, SPLIT_TASK);

    resize(0);

    expect(sideStripCollapsedAtRest()).toBe(true);
    expect(panelDrawnCollapsed("split")).toBe(true);
  });

  it("keeps the strip folded on another task and on Home, and folds panels per task", () => {
    const view = mount(960, SPLIT_TASK);

    view.rerender({ item: SINGLE_TASK });
    expect(sideStripCollapsedAtRest()).toBe(true);
    expect(panelDrawnCollapsed("single")).toBe(false);
    expect(panelDrawnCollapsed("split")).toBe(true);

    view.rerender({ item: null });
    expect(sideStripCollapsedAtRest()).toBe(true);

    // Still too narrow for the task the strip was folded for.
    resize(970);
    expect(sideStripCollapsedAtRest()).toBe(true);

    resize(1440);
    expect(sideStripCollapsedAtRest()).toBe(false);
  });
});

describe("the person's answer to a fold", () => {
  it("keeps a reopened strip and panel open until there has been room again", () => {
    const before = saved();
    mount(960, SPLIT_TASK);

    act(() => {
      useSideTabStripStore.getState().setCollapsed(false);
      useLeftPanelStore.getState().setMainCollapsed("split", false);
    });
    resize(950);

    expect(sideStripCollapsedAtRest()).toBe(false);
    expect(panelDrawnCollapsed("split")).toBe(false);
    expect(saved()).toEqual(before);

    resize(1440);
    resize(960);

    expect(sideStripCollapsedAtRest()).toBe(true);
    expect(panelDrawnCollapsed("split")).toBe(true);
  });

  it("keeps a reopened strip open after a switch to a task with room", () => {
    const view = mount(960, SPLIT_TASK);

    view.rerender({ item: SINGLE_TASK });
    act(() => {
      useSideTabStripStore.getState().setCollapsed(false);
    });

    expect(sideStripCollapsedAtRest()).toBe(false);
  });

  it("saves a collapse made after an open that answered no fold", () => {
    mount(1440, SPLIT_TASK);

    act(() => {
      useSideTabStripStore.getState().setCollapsed(false);
      useLeftPanelStore.getState().setMainCollapsed("split", false);
    });
    act(() => {
      useSideTabStripStore.getState().setCollapsed(true);
      useLeftPanelStore.getState().setMainCollapsed("split", true);
    });

    expect(useSideTabStripStore.getState().collapsed).toBe(true);
    expect(useLeftPanelStore.getState().mainCollapsedByTabId.split).toBe(true);
  });
});
