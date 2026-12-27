import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type {
  ChatMoveHostLineage,
  MovedChatRecordPlacement,
  MovedChatTabRecords,
} from "../use-task-move-progress";
import { baseMove } from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  movedChatTileOffTarget,
  swapMovedTaskTabs,
} from "@/hooks/task-move/use-task-move-progress";
import { readShownChatTileOwnerWith } from "@/lib/chats/known-chat-tile-owner";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { warmChatSession, warmOwnedChatSession } from "./warm-chat-session";
import {
  chatMoveSwapKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";

const MOVE = baseMove({
  state: "done",
  endReason: "moved",
  chats: [
    { chatId: "chat-a", state: "rekeyed", sourceHostId: "host-laptop" },
    { chatId: "chat-b", state: "rekeyed", sourceHostId: "host-mini" },
  ],
});

/** Each moved chat's record host: the computer its tab belongs on. */
const HOSTS: ReadonlyMap<string, MovedChatRecordPlacement> = new Map([
  ["chat-a", { hostId: "host-box", ownerUserId: "env-acme", ownerEpoch: 1 }],
  ["chat-b", { hostId: "host-box", ownerUserId: "env-acme", ownerEpoch: 1 }],
]);

const NO_LINEAGE: ReadonlyMap<string, ChatMoveHostLineage> = new Map();

function tabRecords(
  placements: ReadonlyMap<string, MovedChatRecordPlacement>,
  hostLineage: ReadonlyMap<string, ChatMoveHostLineage>,
  recordsLoaded: boolean,
): MovedChatTabRecords {
  return { placements, hostLineage, recordsLoaded };
}

function record(
  hostId: string,
  ownerUserId: string,
  ownerEpoch: number | null,
): MovedChatRecordPlacement {
  return { hostId, ownerUserId, ownerEpoch };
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

function openOwnedChat(
  tabId: string,
  chatId: string,
  hostId: string,
  ownerUserId: string,
): void {
  useEpicCanvasStore.getState().openTileInTab(tabId, {
    id: chatId,
    instanceId: `${tabId}:${chatId}@${hostId}:${ownerUserId}`,
    type: "chat",
    name: chatId,
    hostId,
    ownerUserId,
  });
}

function chatTilesWithOwner(tabId: string): ReadonlyArray<string> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected canvas");
  return collectPanes(canvas.root).flatMap((pane) =>
    pane.tabInstanceIds.map((instanceId) => {
      const tile = canvas.tilesByInstanceId[instanceId];
      return tile?.type === "chat"
        ? `${tile.id}@${tile.hostId}#${tile.ownerUserId ?? "none"}`
        : "other";
    }),
  );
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
  __getChatSessionRegistryForTests().disposeAll();
  useTaskMoveDialogStore.getState().reset();
});

afterEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __getChatSessionRegistryForTests().disposeAll();
  useTaskMoveDialogStore.getState().reset();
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
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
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
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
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
      hostLineage: NO_LINEAGE,
      recordsLoaded: true,
    });

    expect(registry.peek("task-1", "chat-a", "host-laptop")).toBeNull();
    expect(registry.peek("task-1", "chat-b", "host-box")).not.toBeNull();
    expect(registry.peek("task-1", "chat-stays", "host-laptop")).not.toBeNull();
  });

  it("follows the chat's record host, not the move's target, once the chat continued elsewhere", () => {
    const continued = new Map<string, MovedChatRecordPlacement>([
      ["chat-a", record("host-c", "env-acme", 2)],
      ["chat-b", record("host-box", "env-acme", 1)],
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
        tabRecords(continued, NO_LINEAGE, true),
      ),
    ).toBe(false);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: continued,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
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
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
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
    const behind = new Map([["chat-a", record("host-laptop", "user-me", 0)]]);

    // Done, record not caught up: a tab already on the target stays, with its session.
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: behind,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(false);
    expect(chatTiles(tab)).toEqual(["chat-a@host-box"]);
    expect(registry.peek("task-1", "chat-a", "host-box")).not.toBeNull();
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        MOVE,
        tabRecords(behind, NO_LINEAGE, true),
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
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).not.toContain("chat-a@host-laptop");
    expect(chatTiles(tab)).toContain("chat-a@host-box");

    // The record moves on to a third computer: the tab follows it.
    const later = new Map([["chat-a", record("host-c", "env-acme", 2)]]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: later,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab).every((tile) => tile === "chat-a@host-c")).toBe(true);
    expect(registry.peek("task-1", "chat-a", "host-box")).toBeNull();
  });

  it.each([
    ["names the source", record("host-laptop", "user-me", 0)],
    ["names the target", record("host-box", "env-acme", 1)],
    ["is absent", undefined],
  ])(
    "swaps a tab on a prior lineage computer to where the moved chat now lives when the record %s",
    (_label, placement) => {
      const records = new Map(
        placement === undefined ? [] : [["chat-a", placement]],
      );
      const lineage = new Map<string, ChatMoveHostLineage>([
        [
          "chat-a",
          {
            lineageHostIds: new Set(["host-third"]),
            foreignHostIds: new Set(),
          },
        ],
      ]);
      const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
      openChat(tab, "chat-a", "host-third");
      openChat(tab, "chat-a", "host-laptop");

      expect(
        movedChatTileOffTarget(
          useEpicCanvasStore.getState(),
          "task-1",
          MOVE,
          tabRecords(records, lineage, true),
        ),
      ).toBe(true);
      expect(
        swapMovedTaskTabs({
          epicId: "task-1",
          move: MOVE,
          titles: new Map(),
          records,
          hostLineage: lineage,
          recordsLoaded: true,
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
          tabRecords(records, lineage, true),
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
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(false);
    expect([...chatTiles(tab)].sort()).toEqual([
      "chat-a@host-laptop",
      "chat-a@host-third",
    ]);
  });

  it("swaps a tab that appears at any time in a window that never watched the move", () => {
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-b", "host-mini");
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: HOSTS,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-b@host-box"]);

    // A restored layout or a notification opens the old copy later.
    openChat(tab, "chat-a", "host-laptop");
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        MOVE,
        tabRecords(HOSTS, NO_LINEAGE, true),
      ),
    ).toBe(true);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: MOVE,
        titles: new Map(),
        records: HOSTS,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-b@host-box", "chat-a@host-box"]);
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        MOVE,
        tabRecords(HOSTS, NO_LINEAGE, true),
      ),
    ).toBe(false);
  });

  it("swaps a chat taken from its cloud copy to its record's computer when lineage or owner proves it belongs to the move", () => {
    const cloud: TaskMove = {
      ...MOVE,
      chats: [{ chatId: "chat-a", state: "rekeyed", sourceHostId: null }],
    };
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-laptop");
    const lineage = new Map<string, ChatMoveHostLineage>([
      [
        "chat-a",
        {
          lineageHostIds: new Set(["host-laptop"]),
          foreignHostIds: new Set(),
        },
      ],
    ]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: cloud,
        titles: new Map(),
        records: new Map([["chat-a", record("host-box", "env-acme", 1)]]),
        hostLineage: lineage,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-box"]);
  });

  it.each(
    (["host-laptop", null] as const).flatMap((sourceHostId) => [
      {
        sourceHostId,
        shows: "the moved chat",
        shownOwner: "user-me",
        swaps: true,
      },
      {
        sourceHostId,
        shows: "another person's chat",
        shownOwner: "user-bea",
        swaps: false,
      },
    ]),
  )(
    "asks whose chat an untagged tab on the chat's lineage shows: $shows, source $sourceHostId",
    ({ sourceHostId, shownOwner, swaps }) => {
      const move: TaskMove = {
        ...MOVE,
        chats: [{ chatId: "chat-a", state: "rekeyed", sourceHostId }],
      };
      const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
      openChat(tab, "chat-a", "host-laptop");
      readShownChatTileOwnerWith(() => shownOwner);
      onTestFinished(() => readShownChatTileOwnerWith(() => null));
      const records = new Map([["chat-a", record("host-box", "env-acme", 1)]]);
      const hostLineage = new Map<string, ChatMoveHostLineage>([
        [
          "chat-a",
          {
            lineageHostIds: new Set(["host-laptop"]),
            foreignHostIds: new Set(),
          },
        ],
      ]);

      expect(
        swapMovedTaskTabs({
          epicId: "task-1",
          move,
          titles: new Map(),
          records,
          hostLineage,
          recordsLoaded: true,
        }),
      ).toBe(swaps);
      expect(chatTiles(tab)).toEqual([
        swaps ? "chat-a@host-box" : "chat-a@host-laptop",
      ]);
      // What would have the window swap it again.
      expect(
        movedChatTileOffTarget(
          useEpicCanvasStore.getState(),
          "task-1",
          move,
          tabRecords(records, hostLineage, true),
        ),
      ).toBe(false);
    },
  );

  it("does not trust a stale Host A cloud-copy projection, then follows the destination owner to Host B and a continuation on Host C", () => {
    const cloud: TaskMove = {
      ...MOVE,
      chats: [{ chatId: "chat-a", state: "rekeyed", sourceHostId: null }],
    };
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-a");
    warmChatSession("chat-a", "host-box");
    const registry = __getChatSessionRegistryForTests();
    const stale = new Map([["chat-a", record("host-a", "user-me", 0)]]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: cloud,
        titles: new Map(),
        records: stale,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-box"]);
    expect(registry.peek("task-1", "chat-a", "host-box")).not.toBeNull();
    const target = new Map([["chat-a", record("host-box", "env-acme", 1)]]);
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        cloud,
        tabRecords(target, NO_LINEAGE, true),
      ),
    ).toBe(false);
    openChat(tab, "chat-a", "host-box");
    const continued = new Map([["chat-a", record("host-c", "env-acme", 2)]]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: cloud,
        titles: new Map(),
        records: continued,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-c"]);
    warmChatSession("chat-a", "host-c");
    expect(registry.peek("task-1", "chat-a", "host-box")).toBeNull();
    expect(registry.peek("task-1", "chat-a", "host-c")).not.toBeNull();
  });

  it("rejects a stale prior-tenure row on an A -> B -> A cloud-copy return, then accepts the new epoch and later continuation", () => {
    const returnMove = baseMove({
      from: { kind: "team", environmentId: "env-b" },
      to: { kind: "personal", userId: "user-a" },
      targetHostId: "host-a2",
      state: "done",
      endReason: "moved",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: null,
          ownerEpoch: 2,
        },
      ],
    });
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-a1");
    warmChatSession("chat-a", "host-a1");
    warmChatSession("chat-a", "host-a2");
    const registry = __getChatSessionRegistryForTests();

    // Prior-tenure cached row from A (host-a1, epoch 0 < 2) must not hijack tabs or drop host-a2.
    const priorTenure = new Map([["chat-a", record("host-a1", "user-a", 0)]]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: returnMove,
        titles: new Map(),
        records: priorTenure,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-a2"]);
    expect(registry.peek("task-1", "chat-a", "host-a2")).not.toBeNull();

    // Destination row at epoch 2 confirms host-a2 and releases the stale host-a1 session.
    const landed = new Map([["chat-a", record("host-a2", "user-a", 2)]]);
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        returnMove,
        tabRecords(landed, NO_LINEAGE, true),
      ),
    ).toBe(false);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: returnMove,
        titles: new Map(),
        records: landed,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(false);
    expect(registry.peek("task-1", "chat-a", "host-a1")).toBeNull();
    expect(registry.peek("task-1", "chat-a", "host-a2")).not.toBeNull();

    // Later Continue Here to host-a3 at epoch 3 swaps cleanly and drops host-a2.
    const continued = new Map([["chat-a", record("host-a3", "user-a", 3)]]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: returnMove,
        titles: new Map(),
        records: continued,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-a3"]);
    expect(registry.peek("task-1", "chat-a", "host-a2")).toBeNull();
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
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-box"]);
  });

  it("never reverts a verified Continue Here tab or session back to targetHostId when records empty on park or eviction", () => {
    const move = baseMove({
      state: "done",
      endReason: "moved",
      targetHostId: "host-b",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: "host-a",
          ownerEpoch: 1,
        },
      ],
    });
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-b");
    warmChatSession("chat-a", "host-b");
    const registry = __getChatSessionRegistryForTests();

    // Verified Continue Here to host-c at epoch 2.
    const continued = new Map([["chat-a", record("host-c", "env-acme", 2)]]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move,
        titles: new Map(),
        records: continued,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-c"]);
    warmChatSession("chat-a", "host-c");
    expect(registry.peek("task-1", "chat-a", "host-b")).toBeNull();
    expect(registry.peek("task-1", "chat-a", "host-c")).not.toBeNull();

    // Session parks or evicts so placements are empty: must NOT revert C back to B.
    const empty = new Map<string, MovedChatRecordPlacement>();
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        move,
        tabRecords(empty, NO_LINEAGE, false),
      ),
    ).toBe(false);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move,
        titles: new Map(),
        records: empty,
        hostLineage: NO_LINEAGE,
        recordsLoaded: false,
      }),
    ).toBe(false);
    expect(chatTiles(tab)).toEqual(["chat-a@host-c"]);
    expect(registry.peek("task-1", "chat-a", "host-c")).not.toBeNull();
  });

  it("rejects a later stale lower-epoch snapshot after a higher-epoch verified continuation", () => {
    const move = baseMove({
      state: "done",
      endReason: "moved",
      targetHostId: "host-b",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: "host-a",
          ownerEpoch: 2,
        },
      ],
    });
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-a");
    warmChatSession("chat-a", "host-b");
    const registry = __getChatSessionRegistryForTests();

    // Move lands at host-b (epoch 2), then continues to host-c (epoch 3).
    const landedB = new Map([["chat-a", record("host-b", "env-acme", 2)]]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move,
        titles: new Map(),
        records: landedB,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-b"]);

    const continuedC = new Map([["chat-a", record("host-c", "env-acme", 3)]]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move,
        titles: new Map(),
        records: continuedC,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-c"]);
    warmChatSession("chat-a", "host-c");
    expect(registry.peek("task-1", "chat-a", "host-b")).toBeNull();

    // A later stale snapshot replays host-b at epoch 2 (>= chat.ownerEpoch 2): must NOT revert C or release C.
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        move,
        tabRecords(landedB, NO_LINEAGE, true),
      ),
    ).toBe(false);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move,
        titles: new Map(),
        records: landedB,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(false);
    expect(chatTiles(tab)).toEqual(["chat-a@host-c"]);
    expect(registry.peek("task-1", "chat-a", "host-c")).not.toBeNull();
    expect(
      useTaskMoveDialogStore
        .getState()
        .chatMoveSwaps.get(chatMoveSwapKey("task-1", move.moveId, "chat-a")),
    ).toMatchObject({
      verifiedHostId: "host-c",
      verifiedEpoch: 3,
    });
  });

  it("fails closed for untagged unknown-host tabs when a cloud-copy move completes while parked, while swapping tagged fromOwner tabs and later unparked lineage tabs", () => {
    const cloudMove = baseMove({
      moveId: "move-cloud-parked",
      from: { kind: "personal", userId: "user-a" },
      to: { kind: "team", environmentId: "env-acme" },
      targetHostId: "host-b",
      state: "done",
      endReason: "moved",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: null,
          ownerEpoch: 2,
        },
      ],
    });
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-staying");
    openOwnedChat(tab, "chat-a", "host-staying-2", "user-staying");
    openOwnedChat(tab, "chat-a", "host-a0", "user-a");
    openChat(tab, "chat-a", "host-a1");
    const empty = new Map<string, MovedChatRecordPlacement>();

    // Parked before done (`recordsLoaded: false`): only the user-a tagged tab swaps; both third-owner tabs and the unverified untagged tab stay safe.
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: cloudMove,
        titles: new Map(),
        records: empty,
        hostLineage: NO_LINEAGE,
        recordsLoaded: false,
      }),
    ).toBe(true);
    expect(chatTilesWithOwner(tab)).toEqual([
      "chat-a@host-staying#none",
      "chat-a@host-staying-2#user-staying",
      "chat-a@host-b#env-acme",
      "chat-a@host-a1#none",
    ]);

    // Once unparked and hostLineage loads host-a1 as fromOwner lineage, the waiting untagged host-a1 tab swaps cleanly while third-owner tabs stay untouched.
    const unparkedLineage = new Map<string, ChatMoveHostLineage>([
      [
        "chat-a",
        {
          lineageHostIds: new Set(["host-a1"]),
          foreignHostIds: new Set(["host-staying"]),
        },
      ],
    ]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: cloudMove,
        titles: new Map(),
        records: empty,
        hostLineage: unparkedLineage,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTilesWithOwner(tab)).toEqual([
      "chat-a@host-staying#none",
      "chat-a@host-staying-2#user-staying",
      "chat-a@host-b#env-acme",
    ]);
  });

  it("swaps a genuine fromOwner-tagged restored tab and warm session from an earlier computer absent from byKey, while leaving third-owner tabs and sessions untouched", () => {
    const move = baseMove({
      moveId: "move-restored-earlier",
      from: { kind: "personal", userId: "user-a" },
      to: { kind: "team", environmentId: "env-acme" },
      targetHostId: "host-b",
      state: "done",
      endReason: "moved",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: "host-a1",
          ownerEpoch: 2,
        },
      ],
    });
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openOwnedChat(tab, "chat-a", "host-a0", "user-a");
    openChat(tab, "chat-a", "host-a-removed");
    openChat(tab, "chat-a", "host-staying");
    openOwnedChat(tab, "chat-a", "host-staying-tagged", "user-staying");
    warmOwnedChatSession("chat-a", "host-a0", "user-a");
    warmChatSession("chat-a", "host-a-removed");
    warmOwnedChatSession("chat-a", "host-staying", "user-staying");
    const registry = __getChatSessionRegistryForTests();
    const landedB = new Map([["chat-a", record("host-b", "env-acme", 2)]]);
    // host-a0 is absent from chatRecordRefs; host-a-removed came from chatRecordRefs.removedAt.
    const lineageFromRemoved = new Map<string, ChatMoveHostLineage>([
      [
        "chat-a",
        {
          lineageHostIds: new Set(["host-a-removed"]),
          foreignHostIds: new Set(["host-staying"]),
        },
      ],
    ]);

    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move,
        titles: new Map(),
        records: landedB,
        hostLineage: lineageFromRemoved,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTilesWithOwner(tab)).toEqual([
      "chat-a@host-b#env-acme",
      "chat-a@host-staying#none",
      "chat-a@host-staying-tagged#user-staying",
    ]);
    expect(registry.peek("task-1", "chat-a", "host-a0")).toBeNull();
    expect(registry.peek("task-1", "chat-a", "host-a-removed")).toBeNull();
    expect(registry.peek("task-1", "chat-a", "host-staying")).not.toBeNull();
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        move,
        tabRecords(landedB, lineageFromRemoved, true),
      ),
    ).toBe(false);
  });

  it("uses chat.fromOwnerUserId instead of move.from so a collaborator's moved chat swaps while the task owner's staying private same-id tab and session remain untouched", () => {
    const move = baseMove({
      moveId: "move-collab-shared",
      from: { kind: "personal", userId: "user-owner" },
      to: { kind: "team", environmentId: "env-new" },
      targetHostId: "host-new",
      state: "done",
      endReason: "moved",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: "host-collab",
          fromOwnerUserId: "user-collab",
          ownerEpoch: 2,
        },
      ],
    });
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openOwnedChat(tab, "chat-a", "host-collab", "user-collab");
    openOwnedChat(tab, "chat-a", "host-collab-old", "user-collab");
    openOwnedChat(tab, "chat-a", "host-owner", "user-owner");
    openChat(tab, "chat-a", "host-owner-untagged");
    warmOwnedChatSession("chat-a", "host-collab", "user-collab");
    warmOwnedChatSession("chat-a", "host-owner", "user-owner");
    warmChatSession("chat-a", "host-owner-untagged");
    const registry = __getChatSessionRegistryForTests();
    const landed = new Map([["chat-a", record("host-new", "env-new", 2)]]);
    const lineage = new Map<string, ChatMoveHostLineage>([
      [
        "chat-a",
        {
          lineageHostIds: new Set(["host-collab", "host-new"]),
          foreignHostIds: new Set(["host-owner", "host-owner-untagged"]),
        },
      ],
    ]);

    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move,
        titles: new Map(),
        records: landed,
        hostLineage: lineage,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTilesWithOwner(tab)).toEqual([
      "chat-a@host-new#env-new",
      "chat-a@host-owner#user-owner",
      "chat-a@host-owner-untagged#none",
    ]);
    expect(registry.peek("task-1", "chat-a", "host-collab")).toBeNull();
    expect(registry.peek("task-1", "chat-a", "host-owner")).not.toBeNull();
    expect(
      registry.peek("task-1", "chat-a", "host-owner-untagged"),
    ).not.toBeNull();
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        move,
        tabRecords(landed, lineage, true),
      ),
    ).toBe(false);
  });

  it("leaves a staying third owner's same-id tab and warm session untouched for host-sourced and cloud-copy moves", () => {
    const hostSourced = baseMove({
      from: { kind: "personal", userId: "user-a" },
      to: { kind: "team", environmentId: "env-acme" },
      targetHostId: "host-b",
      state: "done",
      endReason: "moved",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: "host-a",
          ownerEpoch: 2,
        },
      ],
    });
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-a");
    openChat(tab, "chat-a", "host-staying");
    warmChatSession("chat-a", "host-a");
    warmChatSession("chat-a", "host-staying");
    const registry = __getChatSessionRegistryForTests();
    const landedB = new Map([["chat-a", record("host-b", "env-acme", 2)]]);

    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: hostSourced,
        titles: new Map(),
        records: landedB,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-b", "chat-a@host-staying"]);
    expect(registry.peek("task-1", "chat-a", "host-a")).toBeNull();
    expect(registry.peek("task-1", "chat-a", "host-staying")).not.toBeNull();
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        hostSourced,
        tabRecords(landedB, NO_LINEAGE, true),
      ),
    ).toBe(false);

    // Cloud-copy move (`sourceHostId: null`): foreign host from third owner stays untouched even after parking.
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    registry.disposeAll();
    useTaskMoveDialogStore.getState().reset();
    const cloudCopy = baseMove({
      moveId: "move-cloud-staying",
      from: { kind: "personal", userId: "user-a" },
      to: { kind: "team", environmentId: "env-acme" },
      targetHostId: "host-b",
      state: "done",
      endReason: "moved",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: null,
          ownerEpoch: 2,
        },
      ],
    });
    const cloudTab = useEpicCanvasStore
      .getState()
      .openEpicTab("task-1", "Task");
    openChat(cloudTab, "chat-a", "host-a");
    openChat(cloudTab, "chat-a", "host-staying");
    warmChatSession("chat-a", "host-a");
    warmChatSession("chat-a", "host-staying");
    const observedForeign = new Map<string, ChatMoveHostLineage>([
      [
        "chat-a",
        {
          lineageHostIds: new Set(["host-a", "host-b"]),
          foreignHostIds: new Set(["host-staying"]),
        },
      ],
    ]);

    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: cloudCopy,
        titles: new Map(),
        records: landedB,
        hostLineage: observedForeign,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(cloudTab)).toEqual([
      "chat-a@host-b",
      "chat-a@host-staying",
    ]);
    expect(registry.peek("task-1", "chat-a", "host-a")).toBeNull();
    expect(registry.peek("task-1", "chat-a", "host-staying")).not.toBeNull();

    // After parking clears live hostLineage, persisted foreignHostIds still protects host-staying on Continue Here.
    const continuedC = new Map([["chat-a", record("host-c", "env-acme", 3)]]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move: cloudCopy,
        titles: new Map(),
        records: continuedC,
        hostLineage: NO_LINEAGE,
        recordsLoaded: false,
      }),
    ).toBe(true);
    expect(chatTiles(cloudTab)).toEqual([
      "chat-a@host-c",
      "chat-a@host-staying",
    ]);
    expect(registry.peek("task-1", "chat-a", "host-staying")).not.toBeNull();
  });

  it("applies unverified fallback to targetHostId at most once and still honors a later verified placement", () => {
    const move = baseMove({
      state: "done",
      endReason: "moved",
      targetHostId: "host-b",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: "host-a",
          ownerEpoch: 1,
        },
      ],
    });
    const tab = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openChat(tab, "chat-a", "host-a");
    const empty = new Map<string, MovedChatRecordPlacement>();

    // First unverified fallback swaps A -> B.
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move,
        titles: new Map(),
        records: empty,
        hostLineage: NO_LINEAGE,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(tab)).toEqual(["chat-a@host-b"]);

    // Tab moves to C while records are still empty: unverified fallback must not revert C -> B.
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    const secondTab = useEpicCanvasStore
      .getState()
      .openEpicTab("task-1", "Task");
    openChat(secondTab, "chat-a", "host-c");
    expect(
      movedChatTileOffTarget(
        useEpicCanvasStore.getState(),
        "task-1",
        move,
        tabRecords(empty, NO_LINEAGE, false),
      ),
    ).toBe(false);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move,
        titles: new Map(),
        records: empty,
        hostLineage: NO_LINEAGE,
        recordsLoaded: false,
      }),
    ).toBe(false);
    expect(chatTiles(secondTab)).toEqual(["chat-a@host-c"]);

    // Later verified placement on host-d still applies cleanly.
    const verifiedD = new Map([["chat-a", record("host-d", "env-acme", 3)]]);
    const continuedLineage = new Map<string, ChatMoveHostLineage>([
      [
        "chat-a",
        {
          lineageHostIds: new Set(["host-c", "host-d"]),
          foreignHostIds: new Set(),
        },
      ],
    ]);
    expect(
      swapMovedTaskTabs({
        epicId: "task-1",
        move,
        titles: new Map(),
        records: verifiedD,
        hostLineage: continuedLineage,
        recordsLoaded: true,
      }),
    ).toBe(true);
    expect(chatTiles(secondTab)).toEqual(["chat-a@host-d"]);
  });
});
