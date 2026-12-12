import { beforeEach, describe, expect, it, vi } from "vitest";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  TEST_HOST_ID,
  paneLayout,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { openBotTab, showTaskPanel } from "../task-panel-open";

const viewport = vi.hoisted(() => ({ mobile: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return { ...actual, isMobileViewport: () => viewport.mobile };
});
import type { TaskChatRow } from "../task-bots-model";

const TASK_ID = "task-1";

const THREAD: EpicNodeRef = {
  id: "chat-thread",
  instanceId: "inst-thread",
  type: "chat",
  name: "A thread",
  hostId: TEST_HOST_ID,
};

const BOT_A: EpicNodeRef = {
  id: "chat-bot-a",
  instanceId: "inst-bot-a",
  type: "chat",
  name: "Bot A",
  hostId: TEST_HOST_ID,
};

function botRow(id: string): TaskChatRow {
  return {
    id,
    title: "",
    parentId: null,
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: TEST_HOST_ID,
    userId: "user-1",
    pendingMove: false,
  };
}

function openTaskTab(): string {
  return useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
}

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`expected a canvas for ${tabId}`);
  return canvas;
}

beforeEach(() => {
  viewport.mobile = false;
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useMobileTaskPanelStore.setState({ openTabId: null });
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    mainCollapsedByTabId: {},
  });
});

describe("openBotTab", () => {
  it("opens a bot on the left, in a bots pane, when the task shows only a thread", () => {
    const tabId = openTaskTab();
    useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, THREAD);
    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "threads", tabs: [THREAD.id] },
    ]);

    openBotTab(TASK_ID, botRow("chat-bot-b"), TEST_HOST_ID);

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: ["chat-bot-b"] },
      { role: "threads", tabs: [THREAD.id] },
    ]);
  });

  it("opens a bot on the left, in a bots pane, once the last bot's tab is closed beside a thread", () => {
    const tabId = openTaskTab();
    const store = useEpicCanvasStore.getState();
    store.openBotsPaneTileInTab(tabId, BOT_A);
    store.openSidePaneTileInTab(tabId, THREAD);
    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: [BOT_A.id] },
      { role: "threads", tabs: [THREAD.id] },
    ]);

    closeTaskTile(TASK_ID, tabId, BOT_A.instanceId);
    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "threads", tabs: [THREAD.id] },
    ]);

    openBotTab(TASK_ID, botRow("chat-bot-b"), TEST_HOST_ID);

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: ["chat-bot-b"] },
      { role: "threads", tabs: [THREAD.id] },
    ]);
  });

  it("opens nothing for a terminal agent the host is still converting", () => {
    const tabId = openTaskTab();
    useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, THREAD);

    openBotTab(
      TASK_ID,
      { ...botRow("chat-moving"), pendingMove: true },
      TEST_HOST_ID,
    );

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "threads", tabs: [THREAD.id] },
    ]);
  });
});

describe("showTaskPanel", () => {
  it("on the desktop opens the rail panel that shows the view, and no drawer", () => {
    const tabId = openTaskTab();
    useLeftPanelStore.getState().setMainCollapsed(tabId, true);

    showTaskPanel(TASK_ID, "changes", null);

    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "git-diff",
    );
    expect(useLeftPanelStore.getState().isMainCollapsed(tabId)).toBe(false);
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
  });

  it("on the desktop sets the Threads filter it was given", () => {
    const tabId = openTaskTab();

    showTaskPanel(TASK_ID, "threads", "all");

    expect(useTaskPanelStore.getState().threadFilterByTabId[tabId]).toBe("all");
    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "threads",
    );
  });

  it("on the phone shows the view and opens the drawer", () => {
    viewport.mobile = true;
    const tabId = openTaskTab();
    useLeftPanelStore.getState().setMainCollapsed(tabId, true);

    showTaskPanel(TASK_ID, "artifacts", null);

    expect(useTaskPanelStore.getState().viewByTabId[tabId]).toBe("artifacts");
    expect(useLeftPanelStore.getState().isMainCollapsed(tabId)).toBe(false);
    expect(useMobileTaskPanelStore.getState().openTabId).toBe(tabId);
  });

  it("on the desktop opens Agents for the Bots view while Bots is switched off", () => {
    const tabId = openTaskTab();
    useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, "artifacts");
    useLayoutStore.getState().setRegionValues("railBots", { shown: "hidden" });

    showTaskPanel(TASK_ID, "bots", null);

    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "chats",
    );
  });

  it("on the desktop opens Pull Requests for the Changes view while Git Diff is switched off", () => {
    const tabId = openTaskTab();
    useLayoutStore
      .getState()
      .setRegionValues("railGitDiff", { shown: "hidden" });

    showTaskPanel(TASK_ID, "changes", null);

    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "pull-requests",
    );
  });

  it("on the desktop only expands the column, on the panel it had, when Bots and Agents are both switched off", () => {
    const tabId = openTaskTab();
    useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, "artifacts");
    useLeftPanelStore.getState().setMainCollapsed(tabId, true);
    useLayoutStore.getState().setRegionValues("railBots", { shown: "hidden" });
    useLayoutStore
      .getState()
      .setRegionValues("railAgents", { shown: "hidden" });

    showTaskPanel(TASK_ID, "bots", null);

    expect(useLeftPanelStore.getState().isMainCollapsed(tabId)).toBe(false);
    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "artifacts",
    );
  });

  it("keeps the request for a task with no tab yet", () => {
    showTaskPanel(TASK_ID, "bots", "all");

    expect(useTaskPanelStore.getState().pendingViewByEpicId[TASK_ID]).toEqual({
      view: "bots",
      threadFilter: "all",
    });
  });
});
