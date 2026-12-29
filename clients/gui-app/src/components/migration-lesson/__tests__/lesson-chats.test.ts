import { describe, expect, it } from "vitest";
import { lessonChats } from "@/components/migration-lesson/lesson-chats";
import {
  archivedChats,
  beforeNowPairs,
  nowCounts,
} from "@/components/migration-lesson/before-now-pairs";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";

function chat(
  overrides: Partial<ChatProjection> & Pick<ChatProjection, "id">,
): ChatProjection {
  const { id, ...fields } = overrides;
  return {
    id,
    title: fields.title ?? id,
    parentId: fields.parentId ?? null,
    createdAt: fields.createdAt ?? 10,
    updatedAt: fields.updatedAt ?? 10,
    userId: "viewer",
    ownedByViewer: true,
    hostId: "host-local",
    isTitleEditedByUser: false,
    docResident: false,
    settings: null,
    archivedAt: fields.archivedAt ?? null,
    pendingMove: fields.pendingMove ?? false,
    ...fields,
  };
}

function list(...rows: readonly ChatProjection[]): ChatsSlice {
  return {
    byId: Object.fromEntries(rows.map((row) => [row.id, row])),
    allIds: rows.map((row) => row.id),
  };
}

describe("lessonChats", () => {
  it("orders chats by creation date and marks only dated, pre-migration history as Before", () => {
    const result = lessonChats(
      list(
        chat({ id: "after", createdAt: 101, chatKind: "bot" }),
        chat({
          id: "new",
          createdAt: 30,
          chatKind: "bot",
          oldHistory: { version: 1, state: "new" },
        }),
        chat({ id: "unknown-history", createdAt: 20, chatKind: "thread" }),
        chat({
          id: "old",
          createdAt: 10,
          chatKind: "agent",
          oldHistory: { version: 1, state: "unfolded" },
        }),
        chat({
          id: "no-date",
          createdAt: 0,
          chatKind: "bot",
          oldHistory: { version: 1, state: "unfolded" },
        }),
      ),
      100,
    );

    expect(result.map(({ id, isNew }) => [id, isNew])).toEqual([
      ["no-date", true],
      ["old", false],
      ["unknown-history", false],
      ["new", true],
      ["after", true],
    ]);
    expect(result.map(({ kind }) => kind)).toEqual([
      "bot",
      "worker",
      "thread",
      "bot",
      "bot",
    ]);
  });

  it("keeps unknown roles unknown and omits chats still moving out of a terminal", () => {
    const result = lessonChats(
      list(
        chat({ id: "unknown", chatKind: undefined, parentId: "bot" }),
        chat({ id: "moving", chatKind: "agent", pendingMove: true }),
      ),
      100,
    );
    expect(result.map(({ id, kind, isUnder }) => [id, kind, isUnder])).toEqual([
      ["unknown", "not-known", "bot"],
    ]);
  });

  it("puts a newly made unfolded chat on Now even when its date predates migration", () => {
    const result = lessonChats(
      list(
        chat({
          id: "made-new",
          chatKind: "bot",
          createdAt: 20,
          oldHistory: { version: 1, state: "unfolded", madeNew: true },
        }),
      ),
      100,
    );

    expect(result.map(({ id, isNew }) => [id, isNew])).toEqual([
      ["made-new", true],
    ]);
  });

  it.each([
    ["an id", "old-parent", "old-parent", true],
    ["null", null, null, true],
    ["an empty id", "", null, true],
    ["missing", undefined, "current-parent", true],
    ["an id outside the list", "missing-parent", "missing-parent", false],
    ["unavailable", "unavailable", "current-parent", false],
  ] as const)(
    "uses %s for Before while keeping the chat under its current parent in Now",
    (_label, parentBefore, expectedBefore, addOldParent) => {
      const rows = [
        ...(addOldParent && parentBefore === "old-parent"
          ? [chat({ id: "old-parent", chatKind: "bot", createdAt: 1 })]
          : []),
        chat({ id: "current-parent", chatKind: "bot", createdAt: 2 }),
        chat({
          id: "moved-chat",
          chatKind: "agent",
          parentId: "current-parent",
          createdAt: 3,
          oldHistory:
            parentBefore === "unavailable"
              ? { version: 1, state: "unavailable", reason: "no-evidence" }
              : {
                  version: 1,
                  state: "unfolded",
                  ...(parentBefore === undefined ? {} : { parentBefore }),
                },
        }),
      ];
      const chats = lessonChats(list(...rows), 100);
      const moved = chats.find(({ id }) => id === "moved-chat");
      const pairs = beforeNowPairs(chats);
      const beforePair = pairs.find(({ before }) =>
        before.some(({ chat: row }) => row.id === "moved-chat"),
      );
      const nowParent = pairs
        .flatMap(({ now }) => now)
        .find(({ top }) => top.id === "current-parent");

      expect(moved).toMatchObject({
        wasUnder: expectedBefore,
        isUnder: "current-parent",
        isNew: false,
      });
      expect(
        beforePair?.before.some(({ chat: row }) => row.id === "moved-chat"),
      ).toBe(true);
      expect(beforePair?.id).toBe(
        expectedBefore === "missing-parent" || expectedBefore === null
          ? "moved-chat"
          : expectedBefore,
      );
      expect(
        nowParent?.workers.some(({ chat: row }) => row.id === "moved-chat"),
      ).toBe(true);
      if (parentBefore === "missing-parent") {
        expect(pairs.map(({ id }) => id)).not.toContain("missing-parent");
        expect(chats.map(({ name }) => name)).not.toContain("missing-parent");
      }
    },
  );

  it("carries current parent links and archive state for grouping", () => {
    const result = lessonChats(
      list(
        chat({ id: "bot", chatKind: "bot", createdAt: 1 }),
        chat({
          id: "thread",
          chatKind: "thread",
          threadOf: "bot",
          parentId: "bot",
          originThreadId: null,
          createdAt: 2,
        }),
        chat({
          id: "worker",
          chatKind: "agent",
          parentId: "bot",
          originThreadId: "thread",
          archivedAt: 50,
          createdAt: 3,
        }),
      ),
      100,
    );
    expect(
      result.map(({ id, wasUnder, isUnder, threadOf, isArchived }) => ({
        id,
        wasUnder,
        isUnder,
        threadOf,
        isArchived,
      })),
    ).toEqual([
      {
        id: "bot",
        wasUnder: null,
        isUnder: null,
        threadOf: null,
        isArchived: false,
      },
      {
        id: "thread",
        wasUnder: "bot",
        isUnder: "bot",
        threadOf: "bot",
        isArchived: false,
      },
      {
        id: "worker",
        wasUnder: "thread",
        isUnder: "thread",
        threadOf: null,
        isArchived: true,
      },
    ]);
  });

  it("keeps archived parents that hold active chats, counts hidden archived chains once per side, and orders Now-only pairs last", () => {
    const chats = lessonChats(
      list(
        chat({
          id: "archived-parent",
          chatKind: "bot",
          createdAt: 1,
          archivedAt: 20,
          oldHistory: { version: 1, state: "unfolded" },
        }),
        chat({
          id: "active-child",
          chatKind: "agent",
          parentId: "archived-parent",
          createdAt: 2,
          oldHistory: { version: 1, state: "unfolded" },
        }),
        chat({
          id: "archived-chain-top",
          chatKind: "bot",
          createdAt: 3,
          archivedAt: 30,
          oldHistory: { version: 1, state: "unfolded" },
        }),
        chat({
          id: "archived-chain-child",
          chatKind: "agent",
          parentId: "archived-chain-top",
          createdAt: 4,
          archivedAt: 31,
          oldHistory: { version: 1, state: "unfolded" },
        }),
        chat({ id: "now-only", chatKind: "bot", createdAt: 101 }),
        chat({
          id: "unknown-with-parent",
          parentId: "now-only",
          createdAt: 102,
        }),
      ),
      100,
    );
    const pairs = beforeNowPairs(chats);

    expect(pairs.map(({ id }) => id)).toEqual([
      "archived-parent",
      "now-only",
      "unknown-with-parent",
    ]);
    expect(pairs[0]?.before.map(({ chat: row }) => row.id)).toEqual([
      "archived-parent",
      "active-child",
    ]);
    expect(pairs[0]?.now[0]?.top.id).toBe("archived-parent");
    expect(pairs[0]?.now[0]?.workers.map(({ chat: row }) => row.id)).toEqual([
      "active-child",
    ]);
    expect(pairs[2]?.before).toEqual([]);
    expect(pairs[2]?.now[0]?.top.id).toBe("unknown-with-parent");
    expect(nowCounts(pairs)).toBe("1 bot, 1 worker, 1 not updated yet");
    expect(archivedChats(chats, pairs)).toEqual({ before: 2, now: 2 });
  });
});
