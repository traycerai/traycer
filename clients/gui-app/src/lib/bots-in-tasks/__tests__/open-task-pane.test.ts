import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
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

    openInBotsPane(TASK_ID, { node: NEW_BOT, chatOwnerUserId: null });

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
    press(TASK_ID, { node: SAVED_COPY });
    const before = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (before === undefined) throw new Error("expected the task's canvas");
    expect(paneLayout(before)).toEqual([{ role, tabs: [SAVED_COPY.id] }]);

    press(TASK_ID, { node: TEAMMATE_CHAT, chatOwnerUserId: "teammate" });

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
    { first: "the tab that names no owner", openTheirs: openInSidePane },
    { first: "the other owner's tab", openTheirs: openInBotsPane },
  ])("opens its copy, with $first found first", ({ openTheirs }) => {
    warmEpic(TASK_ID, []);
    onTestFinished(coolAllEpics);
    const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
    openInSidePane(TASK_ID, { node: THREAD, chatOwnerUserId: null });
    openTheirs(TASK_ID, { node: THEIRS, chatOwnerUserId: "someone-else" });

    expect(taskChatOpensPublishedCopy(MINE)).toBe(true);
    openInSidePane(TASK_ID, {
      node: taskChatTileRef(MINE),
      chatOwnerUserId: MINE.ownerUserId,
    });

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined || canvas.activePaneId === null)
      throw new Error("expected the task's canvas");
    const front =
      findPaneById(canvas.root, canvas.activePaneId)?.activeTabId ?? "";
    expect(canvas.tilesByInstanceId[front]).toMatchObject({
      type: "published-chat",
      ownerUserId: "me",
    });
    expect(canvas.tilesByInstanceId[THEIRS.instanceId]).toEqual(THEIRS);
  });
});

describe("a saved copy of a chat beside the owner's own live tab", () => {
  const OWN: EpicNodeRef = {
    ...THREAD,
    instanceId: "inst-own",
    ownerUserId: "me",
  };
  const MINE = {
    taskId: TASK_ID,
    chatId: THREAD.id,
    name: THREAD.name,
    ownerHostId: TEST_HOST_ID,
    ownerUserId: "me",
    sessionHostId: TEST_HOST_ID,
  };
  const SAVED = makePublishedChatTileRef({
    taskId: TASK_ID,
    chatId: THREAD.id,
    ownerUserId: "me",
    ownerHostId: TEST_HOST_ID,
    name: THREAD.name,
    hostId: TEST_HOST_ID,
  });

  it("brings the live tab forward, whichever the canvas holds first", () => {
    warmEpic(TASK_ID, []);
    onTestFinished(coolAllEpics);
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    store.openTileInTab(tabId, SAVED);
    store.openTileInTab(tabId, OWN);
    store.openTileInTab(tabId, { ...NEW_BOT, instanceId: "inst-front" });
    const tiles = (): ReadonlyArray<string> =>
      Object.keys(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      );
    expect(tiles()).toEqual([SAVED.instanceId, OWN.instanceId, "inst-front"]);

    expect(taskChatOpensPublishedCopy(MINE)).toBe(false);
    openInSidePane(TASK_ID, {
      node: taskChatTileRef(MINE),
      chatOwnerUserId: MINE.ownerUserId,
    });

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined || canvas.activePaneId === null)
      throw new Error("expected the task's canvas");
    expect(findPaneById(canvas.root, canvas.activePaneId)?.activeTabId).toBe(
      OWN.instanceId,
    );
  });
});
