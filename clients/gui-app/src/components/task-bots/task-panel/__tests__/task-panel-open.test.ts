import { beforeEach, describe, expect, it } from "vitest";
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  TEST_HOST_ID,
  paneLayout,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { openBotTab } from "../task-panel-open";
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
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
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
