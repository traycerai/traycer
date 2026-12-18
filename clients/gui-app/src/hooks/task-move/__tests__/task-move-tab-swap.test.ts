import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { swapMovedTaskTabs } from "@/hooks/task-move/use-task-move-progress";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";

const MOVE: TaskMove = {
  moveId: "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f",
  from: { kind: "personal", userId: "user-me" },
  to: { kind: "team", environmentId: "env-acme" },
  targetHostId: "host-box",
  state: "done",
  endReason: "moved",
  chats: [
    { chatId: "chat-a", state: "rekeyed" },
    { chatId: "chat-b", state: "rekeyed" },
  ],
  folders: [],
};

function openChat(tabId: string, chatId: string, hostId: string): void {
  useEpicCanvasStore.getState().openTileInTab(tabId, {
    id: chatId,
    instanceId: `${tabId}:${chatId}@${hostId}`,
    type: "chat",
    name: chatId,
    hostId,
  });
}

function chatTiles(tabId: string): ReadonlyArray<string> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected canvas");
  return collectPanes(canvas.root).flatMap((pane) =>
    pane.tabInstanceIds.map((instanceId) => {
      const tile = canvas.tilesByInstanceId[instanceId];
      return tile?.type === "chat" ? `${tile.id}@${tile.hostId}` : "other";
    }),
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("swapping a moved task's tabs", () => {
  it("swaps every open tab of every moved chat, in every tab of the task, and nothing else", () => {
    const first = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(first, "chat-a", "host-laptop");
    openChat(first, "chat-stays", "host-laptop");
    openChat(first, "chat-b", "host-mini");
    const second = useEpicCanvasStore
      .getState()
      .openEpicTab("task-1", "Task again");
    openChat(second, "chat-a", "host-laptop");
    const other = useEpicCanvasStore.getState().openEpicTab("task-2", "Other");
    openChat(other, "chat-a", "host-laptop");

    expect(swapMovedTaskTabs("task-1", MOVE, new Map())).toBe(true);

    expect(chatTiles(first)).toEqual([
      "chat-a@host-box",
      "chat-stays@host-laptop",
      "chat-b@host-box",
    ]);
    expect(chatTiles(second)).toEqual(["chat-a@host-box"]);
    expect(chatTiles(other)).toEqual(["chat-a@host-laptop"]);
    // A second pass finds nothing left on the old computers.
    expect(swapMovedTaskTabs("task-1", MOVE, new Map())).toBe(false);
  });
});
