import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { baseMove } from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  movedChatTileOffTarget,
  swapMovedTaskTabs,
} from "@/hooks/task-move/use-task-move-progress";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { warmChatSession } from "./warm-chat-session";

const MOVE = baseMove({
  state: "done",
  endReason: "moved",
  chats: [
    { chatId: "chat-a", state: "rekeyed", sourceHostId: "host-laptop" },
    { chatId: "chat-b", state: "rekeyed", sourceHostId: "host-mini" },
  ],
});

/** Each moved chat's record host: the computer its tab belongs on. */
const HOSTS: ReadonlyMap<string, string> = new Map([
  ["chat-a", "host-box"],
  ["chat-b", "host-box"],
]);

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

    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: HOSTS,
      }),
    ).toBe(true);

    expect(chatTiles(first)).toEqual([
      "chat-a@host-box",
      "chat-stays@host-laptop",
      "chat-b@host-box",
    ]);
    expect(chatTiles(second)).toEqual(["chat-a@host-box"]);
    expect(chatTiles(other)).toEqual(["chat-a@host-laptop"]);
    // A second pass finds nothing left on the old computers.
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: HOSTS,
      }),
    ).toBe(false);
  });

  it("ends a moved chat's session left on its old computer, and keeps one on its new computer or of a chat that stayed", () => {
    warmChatSession("chat-a", "host-laptop");
    warmChatSession("chat-b", "host-box");
    warmChatSession("chat-stays", "host-laptop");
    const registry = __getChatSessionRegistryForTests();
    expect(registry.peek("task-1", "chat-a", "host-laptop")).not.toBeNull();

    swapMovedTaskTabs({
      epicId: "task-1",
      move: MOVE,
      titles: new Map(),
      records: HOSTS,
    });

    expect(registry.peek("task-1", "chat-a", "host-laptop")).toBeNull();
    expect(registry.peek("task-1", "chat-b", "host-box")).not.toBeNull();
    expect(registry.peek("task-1", "chat-stays", "host-laptop")).not.toBeNull();
  });

  it("follows the chat's record host, not the move's target, once the chat continued elsewhere", () => {
    const continued = new Map([
      ["chat-a", "host-c"],
      ["chat-b", "host-box"],
    ]);
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-c");
    warmChatSession("chat-a", "host-c");
    const registry = __getChatSessionRegistryForTests();

    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        MOVE,
        continued,
      ),
    ).toBe(false);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: continued,
      }),
    ).toBe(false);
    expect(chatTiles(tab)).toEqual(["chat-a@host-c"]);
    expect(registry.peek("task-1", "chat-a", "host-c")).not.toBeNull();

    // A stale tab on the source computer still swaps, now to the chat's computer.
    openChat(tab, "chat-a", "host-laptop");
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: continued,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toContain("chat-a@host-c");
    expect(chatTiles(tab)).not.toContain("chat-a@host-laptop");
  });

  it("trusts a record that still names the source only as far as the source's own tabs, and follows it once it names another computer", () => {
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-box");
    warmChatSession("chat-a", "host-box");
    const registry = __getChatSessionRegistryForTests();
    const behind = new Map([["chat-a", "host-laptop"]]);

    // Done, record not caught up: a tab already on the target stays, with its session.
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: behind,
      }),
    ).toBe(false);
    expect(chatTiles(tab)).toEqual(["chat-a@host-box"]);
    expect(registry.peek("task-1", "chat-a", "host-box")).not.toBeNull();
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        MOVE,
        behind,
      ),
    ).toBe(false);

    // A tab on the source still goes to the move's target.
    openChat(tab, "chat-a", "host-laptop");
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: behind,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).not.toContain("chat-a@host-laptop");
    expect(chatTiles(tab)).toContain("chat-a@host-box");

    // The record moves on to a third computer: the tab follows it.
    const later = new Map([["chat-a", "host-c"]]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: later,
      }),
    ).toBe(true);
    expect(chatTiles(tab).every((tile) => tile === "chat-a@host-c")).toBe(true);
    expect(registry.peek("task-1", "chat-a", "host-box")).toBeNull();
  });

  it.each([
    ["names the source", "host-laptop"],
    ["names the target", "host-box"],
    ["is absent", undefined],
  ])(
    "swaps a tab on a third computer to where the moved chat now lives when the record %s",
    (_label, recordHostId) => {
      const records = new Map(
        recordHostId === undefined ? [] : [["chat-a", recordHostId]],
      );
      const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
      openChat(tab, "chat-a", "host-third");
      openChat(tab, "chat-a", "host-laptop");

      expect(
        movedChatTileOffTarget(
          useEpicCanvasStore.getState(),
          "task-1",
          MOVE,
          records,
        ),
      ).toBe(true);
      expect(
        swapMovedTaskTabs({
          epicId: "task-1",
          move: MOVE,
          titles: new Map(),
          records,
        }),
      ).toBe(true);
      expect(chatTiles(tab).every((tile) => tile === "chat-a@host-box")).toBe(
        true,
      );
      expect(
        movedChatTileOffTarget(
          useEpicCanvasStore.getState(),
          "task-1",
          MOVE,
          records,
        ),
      ).toBe(false);
    },
  );

  it("leaves a tab of a chat the move did not re-own alone, whatever computer it is on", () => {
    const left: TaskMove = {
      ...MOVE,
      chats: [
        { chatId: "chat-a", state: "copied", sourceHostId: "host-laptop" },
      ],
    };
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-third");
    openChat(tab, "chat-a", "host-laptop");

    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: left,
        titles: new Map(),
        records: HOSTS,
      }),
    ).toBe(false);
    expect([...chatTiles(tab)].sort()).toEqual([
      "chat-a@host-laptop",
      "chat-a@host-third",
    ]);
  });

  it("swaps a tab that appears at any time in a window that never watched the move, from any computer", () => {
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-mini");
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: HOSTS,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-box"]);

    // A restored layout or a notification opens the old copy later.
    openChat(tab, "chat-a", "host-laptop");
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        MOVE,
        HOSTS,
      ),
    ).toBe(true);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: HOSTS,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-box"]);
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        MOVE,
        HOSTS,
      ),
    ).toBe(false);
  });

  it("swaps a chat taken from its cloud copy, which has no source computer, to its record's computer", () => {
    const cloud: TaskMove = {
      ...MOVE,
      chats: [{ chatId: "chat-a", state: "rekeyed", sourceHostId: null }],
    };
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-laptop");
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: cloud,
        titles: new Map(),
        records: HOSTS,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-box"]);
  });

  it("sends a chat whose record host is not known yet to the move's target", () => {
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-laptop");
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: new Map(),
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-box"]);
  });
});
