import { beforeEach, describe, expect, it } from "vitest";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  TEST_HOST_ID,
  paneLayout,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { openInBotsPane } from "../open-task-pane";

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
