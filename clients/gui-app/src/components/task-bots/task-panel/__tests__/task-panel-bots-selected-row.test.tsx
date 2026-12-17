import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { taskPanelLayout } from "./task-panel-virtual-layout";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  bot,
  botRow,
  botsListState,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  mountBotsList,
  resetBotsListBeforeEach,
  OWNER,
  thread,
} from "./task-panel-bots-list-test-fixture";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

function canvas() {
  const value =
    useEpicCanvasStore.getState().canvasByTabId[botsListState.tabId];
  if (value === undefined) throw new Error("Expected the task canvas");
  return value;
}

function pane(role: "bots" | "threads"): string {
  const value = findPaneByRole(canvas().root, role);
  if (value === null) throw new Error(`Expected the ${role} pane`);
  return value.id;
}

function chat(id: string): EpicCanvasTileRef {
  return {
    ...makeOpenableNodeRef({
      id,
      instanceId: `instance-${id}`,
      type: "chat",
      name: id,
      hostId: HOST,
    }),
    ownerUserId: OWNER,
  };
}

function openBot(id: string): void {
  act(() => {
    useEpicCanvasStore
      .getState()
      .openBotsPaneTileInTab(botsListState.tabId, chat(id));
  });
}

function openThread(id: string): void {
  act(() => {
    useEpicCanvasStore
      .getState()
      .openSidePaneTileInTab(botsListState.tabId, chat(id));
  });
}

function lit(row: HTMLElement): boolean {
  return row.classList.contains("bg-foreground/6");
}

function expectNoFilledWrapper(row: HTMLElement): void {
  let ancestor = row.parentElement;
  while (ancestor !== null) {
    expect(ancestor.classList.contains("bg-foreground/6")).toBe(false);
    ancestor = ancestor.parentElement;
  }
}

describe("selected rows in the task panel bots list", () => {
  beforeEach(() => {
    taskPanelLayout.reset();
    resetBotsListBeforeEach();
  });
  afterEach(() => cleanupBotsListAfterEach());

  it("lights only the bot row when its bots pane is in front", () => {
    mountBotsList([bot("botA", 900), thread("th1", "botA", 760)]);
    openBot("botA");

    expect(lit(botRow("botA"))).toBe(true);
    expect(lit(screen.getByTestId("task-panel-thread-row"))).toBe(false);
    expectNoFilledWrapper(botRow("botA"));
    expectNoFilledWrapper(screen.getByTestId("task-panel-thread-row"));
  });

  it("lights only the thread when its side pane is in front", () => {
    mountBotsList([bot("botA", 900), thread("th1", "botA", 760)]);
    openThread("th1");

    expect(lit(botRow("botA"))).toBe(false);
    expect(lit(screen.getByTestId("task-panel-thread-row"))).toBe(true);
    expectNoFilledWrapper(botRow("botA"));
    expectNoFilledWrapper(screen.getByTestId("task-panel-thread-row"));
  });

  it("chooses the active pane when its bot and thread are both in front", () => {
    mountBotsList([bot("botA", 900), thread("th1", "botA", 760)]);
    openBot("botA");
    openThread("th1");

    act(() => {
      useEpicCanvasStore
        .getState()
        .setActiveTilePane(botsListState.tabId, pane("bots"));
    });
    expect(lit(botRow("botA"))).toBe(true);
    expect(lit(screen.getByTestId("task-panel-thread-row"))).toBe(false);

    act(() => {
      useEpicCanvasStore
        .getState()
        .setActiveTilePane(botsListState.tabId, pane("threads"));
    });
    expect(lit(botRow("botA"))).toBe(false);
    expect(lit(screen.getByTestId("task-panel-thread-row"))).toBe(true);
  });

  it("lights the thread when another chat occupies the active pane", () => {
    mountBotsList([bot("botA", 900), thread("th1", "botA", 760)]);
    openBot("botA");
    openThread("th1");
    act(() => {
      const store = useEpicCanvasStore.getState();
      const otherPane = store.splitPaneEmptyInTab(
        botsListState.tabId,
        pane("bots"),
        "horizontal",
      );
      if (otherPane === null) throw new Error("Expected another pane");
      store.openTileInTab(botsListState.tabId, chat("other-chat"));
      expect(canvas().activePaneId).toBe(otherPane);
    });
    expect(lit(botRow("botA"))).toBe(false);
    expect(lit(screen.getByTestId("task-panel-thread-row"))).toBe(true);
    expectNoFilledWrapper(botRow("botA"));
    expectNoFilledWrapper(screen.getByTestId("task-panel-thread-row"));
  });

  it("lights the active thread among two threads and preserves another bot", () => {
    mountBotsList([
      bot("botA", 900),
      thread("th1", "botA", 760),
      thread("th2", "botA", 750),
      bot("botB", 700),
    ]);
    openBot("botB");
    openThread("th1");
    act(() => {
      const store = useEpicCanvasStore.getState();
      const threadsPane = pane("threads");
      const split = store.splitPaneEmptyInTab(
        botsListState.tabId,
        threadsPane,
        "horizontal",
      );
      if (split === null) throw new Error("Expected a second threads pane");
      store.openTileInTab(botsListState.tabId, chat("th2"));
      store.setActiveTilePane(botsListState.tabId, threadsPane);
    });

    const threadRows = screen.getAllByTestId("task-panel-thread-row");
    expect(threadRows.map(lit)).toEqual([true, false]);
    expect(lit(botRow("botB"))).toBe(true);
    expect(lit(botRow("botA"))).toBe(false);
  });

  it("lights both threads when neither is in the active pane", () => {
    mountBotsList([
      bot("botA", 900),
      thread("th1", "botA", 760),
      thread("th2", "botA", 750),
    ]);
    const tabId = botsListState.tabId;
    openThread("th1");
    const threadsPane = pane("threads");
    act(() => {
      const store = useEpicCanvasStore.getState();
      const secondPane = store.splitPaneEmptyInTab(
        tabId,
        threadsPane,
        "horizontal",
      );
      if (secondPane === null)
        throw new Error("Expected a second threads pane");
      store.openTileInTab(tabId, chat("th2"));
      const otherPane = store.splitPaneEmptyInTab(
        tabId,
        secondPane,
        "horizontal",
      );
      if (otherPane === null) throw new Error("Expected a third pane");
      store.openTileInTab(tabId, chat("other-chat"));
      store.setActiveTilePane(tabId, otherPane);
    });
    expect(screen.getAllByTestId("task-panel-thread-row").map(lit)).toEqual([
      true,
      true,
    ]);
    expect(lit(botRow("botA"))).toBe(false);
  });

  it("leaves every row unlit when no chat is open", () => {
    mountBotsList([bot("botA", 900), thread("th1", "botA", 760)]);

    expect(lit(botRow("botA"))).toBe(false);
    expect(lit(screen.getByTestId("task-panel-thread-row"))).toBe(false);
    expectNoFilledWrapper(botRow("botA"));
    expectNoFilledWrapper(screen.getByTestId("task-panel-thread-row"));
  });
});
