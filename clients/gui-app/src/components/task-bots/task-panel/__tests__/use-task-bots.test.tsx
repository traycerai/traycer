import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useFrontBotChatId, useInFrontOnCanvas } from "../use-task-bots";

const viewport = vi.hoisted(() => ({
  isMobile: false,
  /** How many tiles the phone's width has room for. */
  tilesThatFit: 1,
}));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.isMobile,
}));

vi.mock("@/hooks/ui/use-installed-app-level2-form", () => ({
  useInstalledAppTileForm: (openTiles: number) => ({
    level2: "bar",
    tiles: Math.min(openTiles, viewport.tilesThatFit),
  }),
}));

const BOT: EpicCanvasTileRef = {
  id: "bot-1",
  instanceId: "inst-bot-1",
  type: "chat",
  name: "Bot",
  hostId: "host-1",
};
const THREAD: EpicCanvasTileRef = {
  id: "thread-1",
  instanceId: "inst-thread-1",
  type: "chat",
  name: "Thread",
  hostId: "host-1",
};

/** A task tab with the bot's pane on the left and the thread's on the right. */
function openTaskCanvas(): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab("task-1", "Task");
  act(() => {
    store.openBotsPaneTileInTab(tabId, BOT);
    store.openSidePaneTileInTab(tabId, THREAD);
  });
  return tabId;
}

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`Expected a canvas for ${tabId}`);
  return canvas;
}

function paneIdOfRole(tabId: string, role: "bots" | "threads"): string {
  const pane = findPaneByRole(canvasOf(tabId).root, role);
  if (pane === null) throw new Error(`Expected a ${role} pane`);
  return pane.id;
}

function renderInFront(tabId: string, nodeIds: ReadonlyArray<string>) {
  return renderHook(() => useInFrontOnCanvas(nodeIds), {
    wrapper: (props: { readonly children: ReactNode }) =>
      createElement(EpicViewTabContext.Provider, {
        value: tabId,
        children: props.children,
      }),
  });
}

describe("what a task's panel marks as in front", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    viewport.isMobile = false;
    viewport.tilesThatFit = 1;
  });

  it("marks only the thread on a phone showing one tile, the threads pane being active", () => {
    viewport.isMobile = true;
    const tabId = openTaskCanvas();
    expect(canvasOf(tabId).activePaneId).toBe(paneIdOfRole(tabId, "threads"));

    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(true);
    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(false);
    expect(
      renderHook(() => useFrontBotChatId(tabId)).result.current,
    ).toBeNull();
  });

  it("marks only the bot on a phone showing one tile, the bots pane being active", () => {
    viewport.isMobile = true;
    const tabId = openTaskCanvas();
    act(() => {
      useEpicCanvasStore
        .getState()
        .setActiveTilePane(tabId, paneIdOfRole(tabId, "bots"));
    });

    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(true);
    expect(renderHook(() => useFrontBotChatId(tabId)).result.current).toBe(
      BOT.id,
    );
    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(false);
  });

  it("marks both on a phone with room for two tiles when the second slot names the bot", () => {
    viewport.isMobile = true;
    viewport.tilesThatFit = 2;
    const tabId = openTaskCanvas();
    act(() => {
      useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
        instanceId: BOT.instanceId,
        transient: false,
      });
    });

    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(true);
    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(true);
    expect(renderHook(() => useFrontBotChatId(tabId)).result.current).toBe(
      BOT.id,
    );
  });

  it("marks both on the desktop layout, one tab in front of each pane", () => {
    const tabId = openTaskCanvas();

    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(true);
    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(true);
    expect(renderHook(() => useFrontBotChatId(tabId)).result.current).toBe(
      BOT.id,
    );
  });
});
