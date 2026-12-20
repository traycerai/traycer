import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  type MovedChatHosts,
  movedChatTileOffTarget,
  swapMovedTaskTabs,
} from "@/hooks/task-move/use-task-move-progress";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { warmChatSession } from "./warm-chat-session";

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

/** Each moved chat's record host: the computer its tab belongs on. */
const HOSTS: ReadonlyMap<string, string> = new Map([
  ["chat-a", "host-box"],
  ["chat-b", "host-box"],
]);

const NO_SOURCES: ReadonlyMap<string, string> = new Map();

function seen(
  record: ReadonlyMap<string, string>,
  source: ReadonlyMap<string, string>,
): MovedChatHosts {
  return { record, source };
}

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
        hosts: seen(HOSTS, NO_SOURCES),
        unseenSources: true,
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
        hosts: seen(HOSTS, NO_SOURCES),
        unseenSources: true,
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
      hosts: seen(HOSTS, NO_SOURCES),
      unseenSources: true,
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
        seen(continued, NO_SOURCES),
      ),
    ).toBe(false);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        hosts: seen(continued, NO_SOURCES),
        unseenSources: true,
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
        hosts: seen(continued, NO_SOURCES),
        unseenSources: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toContain("chat-a@host-c");
    expect(chatTiles(tab)).not.toContain("chat-a@host-laptop");
  });

  it("trusts a record that still names the source only as far as the source's own tabs, and follows it once it names another computer", () => {
    const sources = new Map([["chat-a", "host-laptop"]]);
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
        hosts: seen(behind, sources),
        unseenSources: true,
      }),
    ).toBe(false);
    expect(chatTiles(tab)).toEqual(["chat-a@host-box"]);
    expect(registry.peek("task-1", "chat-a", "host-box")).not.toBeNull();
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        MOVE,
        seen(behind, sources),
      ),
    ).toBe(false);

    // A tab on the source still goes to the move's target.
    openChat(tab, "chat-a", "host-laptop");
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        hosts: seen(behind, sources),
        unseenSources: true,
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
        hosts: seen(later, sources),
        unseenSources: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab).every((tile) => tile === "chat-a@host-c")).toBe(true);
    expect(registry.peek("task-1", "chat-a", "host-box")).toBeNull();
  });

  it("leaves a tab opened on purpose on another computer alone, and swaps only the tabs on the computers the chat left", () => {
    const sources = new Map([["chat-a", "host-laptop"]]);
    const caught = new Map([["chat-a", "host-box"]]);
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-laptop");
    openChat(tab, "chat-a", "host-mini");

    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        hosts: seen(caught, sources),
        unseenSources: false,
      }),
    ).toBe(true);
    expect([...chatTiles(tab)].sort()).toEqual([
      "chat-a@host-box",
      "chat-a@host-mini",
    ]);
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        MOVE,
        seen(caught, sources),
      ),
    ).toBe(false);
  });

  it("swaps a chat whose source was not seen only on the first look at the move", () => {
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-mini");
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        hosts: seen(HOSTS, NO_SOURCES),
        unseenSources: false,
      }),
    ).toBe(false);
    expect(chatTiles(tab)).toEqual(["chat-a@host-mini"]);
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        MOVE,
        seen(HOSTS, NO_SOURCES),
      ),
    ).toBe(false);
  });

  it("leaves a chat alone while its record host is not known", () => {
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-laptop");
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        hosts: seen(new Map(), NO_SOURCES),
        unseenSources: true,
      }),
    ).toBe(false);
    expect(chatTiles(tab)).toEqual(["chat-a@host-laptop"]);
  });
});
