import { afterEach, describe, expect, it } from "vitest";
import { censusOf } from "@/lib/bots-in-tasks";
import {
  threadPathOf,
  threadPathBotId,
  threadPathRow,
  type ThreadPath,
} from "@/components/courier/thread-path";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import {
  BOT_PARENT,
  threadDisplayParents,
  threadDisplayRows,
  type ThreadTreeNode,
} from "@/components/task-bots/task-panel/thread-display-rows";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";

afterEach(() => {
  coolAllEpics();
});

function row(
  id: string,
  originThreadId: string | null,
  options: Partial<TaskChatRow>,
): TaskChatRow {
  const isBot = id === "bot";
  return {
    id,
    title: id,
    parentId: isBot ? null : "bot",
    parentKind: isBot ? "none" : "chat",
    threadOf: isBot ? null : "bot",
    chatKind: isBot ? "bot" : "thread",
    appearance: undefined,
    createdAt: 10,
    updatedAt: 10,
    archivedAt: null,
    ownedByViewer: true,
    hostId: "host-a",
    userId: "owner-a",
    starterUserId: "owner-a",
    pendingMove: false,
    firstMessageAt: 1,
    originThreadId,
    ...options,
  };
}

function direct(id: string): TaskChatRow {
  return row(id, null, {});
}

function path(
  rows: ReadonlyArray<TaskChatRow>,
  threadId: string,
): ThreadPath | null {
  return threadPathOf({
    rows,
    census: censusOf({
      chatIds: rows.map(({ id }) => id),
      uncheckedChatIds: [],
    }),
    botId: "bot",
    threadId,
  });
}

function names(result: ThreadPath | null): ReadonlyArray<string> | null {
  return result === null
    ? null
    : [result.bot.id, ...result.threads.map(({ id }) => id)];
}

function requirePath(result: ThreadPath | null): ThreadPath {
  if (result === null) throw new Error("expected a thread path");
  return result;
}

function node(chat: TaskChatRow): ThreadTreeNode {
  return { chat };
}

describe("threadDisplayParents", () => {
  it("matches the parent implied by each row's nesting in threadDisplayRows", () => {
    const candidates = [
      row("A", "B", {}),
      row("B", "A", {}),
      row("loop-entry", "A", {}),
      row("identity-source", null, { hostId: "host-a" }),
      row("identity-conflict", "identity-source", { hostId: "host-b" }),
      direct("root"),
      row("child", "root", {}),
      row("grandchild", "child", {}),
    ];
    const parents = threadDisplayParents(candidates.map(node));
    const index = new Map(candidates.map(({ id }, at) => [id, at]));
    const indexOf = (id: string): number => {
      const at = index.get(id);
      if (at === undefined) throw new Error(`missing thread row: ${id}`);
      return at;
    };
    const stack = new Map<number, number>();
    for (const display of threadDisplayRows(
      candidates.map((chat) => ({ chat })),
      null,
    )) {
      const child = indexOf(display.thread.chat.id);
      let expectedParent = BOT_PARENT;
      if (display.depth > 1) {
        const precedingParent = stack.get(display.depth - 1);
        if (precedingParent === undefined) {
          throw new Error(
            `missing preceding row at depth ${display.depth - 1}`,
          );
        }
        expectedParent = precedingParent;
      }
      expect(parents[child]).toBe(expectedParent);
      for (const depth of stack.keys()) {
        if (depth >= display.depth) stack.delete(depth);
      }
      stack.set(display.depth, child);
    }
  });
});

describe("threadPathOf", () => {
  it("qualifies the bot id with the tile's owner and thread identity", () => {
    const taskId = "thread-path-bot-qualification";
    const hostId = "thread-path-host";
    const userId = "thread-path-owner";
    warmEpic(taskId, [
      chatProjection("bot", {
        chatKind: "bot",
        hostId,
        userId,
      }),
      chatProjection("thread", {
        parentId: "bot",
        threadOf: "bot",
        originThreadId: "ancestor",
        chatKind: "thread",
        hostId,
        userId,
      }),
      chatProjection("ancestor", {
        parentId: "bot",
        threadOf: "bot",
        chatKind: "thread",
        hostId,
        userId,
      }),
    ]);
    const session = __getOpenEpicRegistryForTests().peek(taskId);
    if (session === null) throw new Error("expected the open task");
    handleHostIds.set(session, hostId);
    const state = {
      ...session.store.getState(),
      chatRecordListAuthoritative: true,
    };
    const tile = {
      taskId,
      chatId: "thread",
      sessionHostId: hostId,
      owner: { hostId, userId },
      instanceId: "thread-tile-instance",
    };
    const titleOwner = { ownerUserId: userId, withheld: false };

    expect(threadPathBotId(state, tile, titleOwner, userId)).toBe("bot");
    expect(threadPathBotId(state, tile, titleOwner, null)).toBe("bot");
    expect(threadPathBotId(state, tile, titleOwner, "other-owner")).toBeNull();
    expect(
      threadPathBotId(
        {
          ...state,
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              thread: { ...state.chats.byId.thread, originThreadId: null },
            },
          },
        },
        tile,
        titleOwner,
        userId,
      ),
    ).toBeNull();
    expect(
      threadPathBotId(state, tile, { ...titleOwner, withheld: true }, userId),
    ).toBeNull();
    expect(
      threadPathBotId(
        state,
        tile,
        { ownerUserId: "someone-else", withheld: false },
        userId,
      ),
    ).toBeNull();
    expect(
      threadPathBotId(
        { ...state, chatRecordListAuthoritative: false },
        tile,
        titleOwner,
        userId,
      ),
    ).toBeNull();
    expect(
      threadPathBotId(
        state,
        { ...tile, chatId: "missing" },
        titleOwner,
        userId,
      ),
    ).toBeNull();
  });

  it("has no path for a direct thread", () => {
    expect(names(path([direct("bot"), direct("X")], "X"))).toBeNull();
  });

  it("shows the bot and the direct ancestor at level two", () => {
    expect(
      names(path([direct("bot"), direct("X"), row("Y", "X", {})], "Y")),
    ).toEqual(["bot", "X"]);
  });

  it("shows each level in order for a level-four thread", () => {
    expect(
      names(
        path(
          [
            direct("bot"),
            direct("X"),
            row("Y", "X", {}),
            row("Z", "Y", {}),
            row("U", "Z", {}),
          ],
          "U",
        ),
      ),
    ).toEqual(["bot", "X", "Y", "Z"]);
  });

  it("stops at the first missing ancestor and has no path when none resolve", () => {
    expect(
      names(path([direct("bot"), row("X", "missing", {})], "X")),
    ).toBeNull();
    expect(
      names(path([direct("bot"), row("T", "A", {}), row("U", "T", {})], "U")),
    ).toEqual(["bot", "T"]);
  });

  it("leaves a known-unwritten ancestor out of the display candidates", () => {
    expect(
      names(
        path(
          [
            direct("bot"),
            row("A", null, { firstMessageAt: null }),
            row("T", "A", {}),
            row("U", "T", {}),
          ],
          "U",
        ),
      ),
    ).toEqual(["bot", "T"]);
  });

  it.each([
    { hostId: "host-b", userId: "owner-a" },
    { hostId: "host-a", userId: "owner-b" },
  ])("omits a source with conflicting identity", (identity) => {
    expect(
      names(
        path([direct("bot"), row("X", null, identity), row("Y", "X", {})], "Y"),
      ),
    ).toBeNull();
  });

  it("returns no thread levels for a loop or a chain entering a loop", () => {
    expect(
      names(path([direct("bot"), row("A", "B", {}), row("B", "A", {})], "A")),
    ).toBeNull();
    expect(
      names(
        path(
          [
            direct("bot"),
            row("A", "B", {}),
            row("B", "A", {}),
            row("entry", "A", {}),
          ],
          "entry",
        ),
      ),
    ).toBeNull();
  });

  it("keeps a resolved archived ancestor and leaves the archive marker for its caller", () => {
    const archived = row("A", null, { archivedAt: 99 });
    const result = path([direct("bot"), archived, row("B", "A", {})], "B");
    expect(names(result)).toEqual(["bot", "A"]);
    expect(result?.threads[0].archivedAt).toBe(99);
  });

  it("does not draw a path for a bot that is absent or not a settled bot", () => {
    expect(names(path([direct("X"), row("Y", "X", {})], "Y"))).toBeNull();
    expect(
      names(
        path(
          [
            row("bot", null, { chatKind: "thread" }),
            direct("X"),
            row("Y", "X", {}),
          ],
          "Y",
        ),
      ),
    ).toBeNull();
  });
});

describe("threadPathRow", () => {
  it.each([2, 3, 4, 6])(
    "folds the middle levels oldest first at level %i",
    (level) => {
      const rows = [
        direct("bot"),
        direct("thread-1"),
        ...Array.from({ length: level - 1 }, (_, index) =>
          row(`thread-${index + 2}`, `thread-${index + 1}`, {}),
        ),
      ];
      const result = path(rows, `thread-${level}`);
      if (result === null) throw new Error("expected a thread path");
      const display = threadPathRow(result, {
        onPhone: false,
        namedInTileBar: false,
      });
      expect(display.folded.map(({ id }) => id)).toEqual(
        Array.from({ length: level - 2 }, (_, index) => `thread-${index + 1}`),
      );
      expect(display.source.id).toBe(`thread-${level - 1}`);
    },
  );

  it("shows the ellipsis only when a middle level exists", () => {
    const two = path(
      [direct("bot"), direct("source"), row("current", "source", {})],
      "current",
    );
    const three = path(
      [
        direct("bot"),
        direct("thread-1"),
        row("source", "thread-1", {}),
        row("current", "source", {}),
      ],
      "current",
    );
    expect(
      threadPathRow(requirePath(two), {
        onPhone: false,
        namedInTileBar: false,
      }).folded,
    ).toHaveLength(0);
    expect(
      threadPathRow(requirePath(three), {
        onPhone: false,
        namedInTileBar: false,
      }).folded.map(({ id }) => id),
    ).toEqual(["thread-1"]);
  });

  it("shows a face-only bot on a phone only beside a folded level", () => {
    const directSource = path(
      [direct("bot"), direct("source"), row("current", "source", {})],
      "current",
    );
    const foldedSource = path(
      [
        direct("bot"),
        direct("thread-1"),
        row("source", "thread-1", {}),
        row("current", "source", {}),
      ],
      "current",
    );
    expect(
      threadPathRow(requirePath(directSource), {
        onPhone: true,
        namedInTileBar: false,
      }).botFaceOnly,
    ).toBe(false);
    expect(
      threadPathRow(requirePath(foldedSource), {
        onPhone: true,
        namedInTileBar: false,
      }).botFaceOnly,
    ).toBe(true);
  });

  it.each([
    { onPhone: false, namedInTileBar: true, expected: true },
    { onPhone: true, namedInTileBar: false, expected: true },
    { onPhone: true, namedInTileBar: true, expected: false },
  ])(
    "hides the current crumb only when the phone tile bar names it: $onPhone/$namedInTileBar",
    ({ onPhone, namedInTileBar, expected }) => {
      const result = path(
        [direct("bot"), direct("source"), row("current", "source", {})],
        "current",
      );
      if (result === null) throw new Error("expected a thread path");
      expect(
        threadPathRow(result, { onPhone, namedInTileBar }).showsCurrent,
      ).toBe(expected);
    },
  );
});
