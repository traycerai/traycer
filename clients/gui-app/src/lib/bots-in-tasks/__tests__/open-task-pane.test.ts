import { beforeEach, describe, expect, it } from "vitest";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  TEST_HOST_ID,
  paneLayout,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import {
  openInBotsPane,
  openInSidePane,
  taskChatOpensPublishedCopy,
  taskChatTileRef,
} from "../open-task-pane";

const TASK_ID = "task-1";

const THREAD: EpicNodeRef = {
  id: "chat-thread",
  instanceId: "inst-thread",
  type: "chat",
  name: "A thread",
  hostId: TEST_HOST_ID,
};

const NEW_BOT: EpicNodeRef = {
  id: "chat-new-bot",
  instanceId: "inst-new-bot",
  type: "chat",
  name: "New bot",
  hostId: TEST_HOST_ID,
};

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("openInBotsPane (Add a bot)", () => {
  it("opens the new bot on the left, in a bots pane, when the task shows only a thread", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
    useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, THREAD);

    openInBotsPane(TASK_ID, NEW_BOT);

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    expect(paneLayout(canvas)).toEqual([
      { role: "bots", tabs: [NEW_BOT.id] },
      { role: "threads", tabs: [THREAD.id] },
    ]);
  });
});

describe("opening a teammate's chat whose published copy is still open", () => {
  const TEAMMATE_CHAT: EpicNodeRef = {
    id: "chat-teammate",
    instanceId: "inst-teammate",
    type: "chat",
    name: "Their bot",
    hostId: "their-host",
    ownerUserId: "teammate",
  };
  const SAVED_COPY = makePublishedChatTileRef({
    taskId: TASK_ID,
    chatId: TEAMMATE_CHAT.id,
    ownerUserId: "teammate",
    ownerHostId: "their-host",
    name: "Their bot",
    hostId: TEST_HOST_ID,
  });

  it.each([
    { open: "a bot from the Bots list", role: "bots", press: openInBotsPane },
    { open: "a thread", role: "threads", press: openInSidePane },
  ] as const)("keeps one tab for $open", ({ role, press }) => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    press(TASK_ID, SAVED_COPY);
    const before = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (before === undefined) throw new Error("expected the task's canvas");
    expect(paneLayout(before)).toEqual([{ role, tabs: [SAVED_COPY.id] }]);

    press(TASK_ID, TEAMMATE_CHAT);

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    expect(paneLayout(canvas)).toEqual([{ role, tabs: [TEAMMATE_CHAT.id] }]);
  });
});

describe("opening a chat with a tab that names no owner and another owner's tab at its address", () => {
  const THEIRS: EpicNodeRef = {
    ...THREAD,
    instanceId: "inst-theirs",
    ownerUserId: "someone-else",
  };
  const MINE = {
    taskId: TASK_ID,
    chatId: THREAD.id,
    name: THREAD.name,
    ownerHostId: TEST_HOST_ID,
    ownerUserId: "me",
    sessionHostId: TEST_HOST_ID,
  };

  it.each([
    {
      opens: "its tab that names no owner, where that is the one found first",
      openTheirs: openInSidePane,
      opened: { instanceId: THREAD.instanceId },
      asCopy: false,
    },
    {
      opens: "its copy, where the other owner's is the one found first",
      openTheirs: openInBotsPane,
      opened: { type: "published-chat", ownerUserId: "me" },
      asCopy: true,
    },
  ])("opens $opens", ({ openTheirs, opened, asCopy }) => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
    openInSidePane(TASK_ID, THREAD);
    openTheirs(TASK_ID, THEIRS);

    expect(taskChatOpensPublishedCopy(MINE)).toBe(asCopy);
    openInSidePane(TASK_ID, taskChatTileRef(MINE));

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined || canvas.activePaneId === null)
      throw new Error("expected the task's canvas");
    const front =
      findPaneById(canvas.root, canvas.activePaneId)?.activeTabId ?? "";
    expect(canvas.tilesByInstanceId[front]).toMatchObject(opened);
    expect(canvas.tilesByInstanceId[THEIRS.instanceId]).toEqual(THEIRS);
  });
});
