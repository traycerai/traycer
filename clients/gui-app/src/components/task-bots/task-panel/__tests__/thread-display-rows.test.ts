import { describe, expect, it } from "vitest";
import type { TaskChatRow, TaskThreadSummary } from "../task-bots-model";
import { threadDisplayRows } from "../thread-display-rows";

function thread(
  id: string,
  createdAt: number,
  originThreadId: string | null | undefined,
): TaskThreadSummary {
  const chat: TaskChatRow = {
    id,
    title: id,
    parentId: "bot",
    threadOf: "bot",
    chatKind: "thread",
    appearance: undefined,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    ownedByViewer: true,
    hostId: "host",
    userId: "viewer",
    starterUserId: "viewer",
    pendingMove: false,
    ...(originThreadId === undefined ? {} : { originThreadId }),
  };
  return {
    chat,
    botId: "bot",
    activity: "idle",
    workerActivity: "idle",
    needsYou: null,
    failed: false,
    workerFailedHostIds: [],
    failedHostIds: [],
  };
}

function rows(threads: ReadonlyArray<TaskThreadSummary>) {
  return threadDisplayRows(threads).map(({ thread: item, ...line }) => ({
    id: item.chat.id,
    ...line,
  }));
}

function withIdentity(
  item: TaskThreadSummary,
  hostId: string | null,
  userId: string | null,
): TaskThreadSummary {
  return { ...item, chat: { ...item.chat, hostId, userId } };
}

describe("threadDisplayRows", () => {
  it("keeps direct threads at depth one in newest first order", () => {
    expect(
      rows([
        thread("new", 3, null),
        thread("middle", 2, null),
        thread("old", 1, null),
      ]),
    ).toEqual([
      { id: "new", depth: 1, startsAtParent: true, rails: [] },
      { id: "middle", depth: 1, startsAtParent: false, rails: [] },
      { id: "old", depth: 1, startsAtParent: false, rails: [] },
    ]);
  });

  it("places one nested thread after its parent", () => {
    expect(
      rows([thread("parent", 2, null), thread("child", 1, "parent")]),
    ).toEqual([
      { id: "parent", depth: 1, startsAtParent: true, rails: [] },
      { id: "child", depth: 2, startsAtParent: true, rails: [] },
    ]);
  });

  it("places a three-level thread chain in parent-first order", () => {
    expect(
      rows([thread("A", 3, null), thread("B", 2, "A"), thread("C", 1, "B")]),
    ).toEqual([
      { id: "A", depth: 1, startsAtParent: true, rails: [] },
      { id: "B", depth: 2, startsAtParent: true, rails: [] },
      { id: "C", depth: 3, startsAtParent: true, rails: [] },
    ]);
  });

  it("orders branches by newest start and places each child immediately after its parent", () => {
    const input = [
      thread("who-signs-off", 5, "rollback"),
      thread("feature-flag", 4, "billing"),
      thread("invoice-wording", 3, null),
      thread("rollback", 2, "billing"),
      thread("billing", 1, null),
    ];
    expect(rows(input)).toEqual([
      { id: "billing", depth: 1, startsAtParent: true, rails: [] },
      { id: "rollback", depth: 2, startsAtParent: true, rails: [1] },
      { id: "who-signs-off", depth: 3, startsAtParent: true, rails: [1, 2] },
      { id: "feature-flag", depth: 2, startsAtParent: false, rails: [1] },
      { id: "invoice-wording", depth: 1, startsAtParent: false, rails: [] },
    ]);
  });

  it("puts a thread under the bot when its source is absent", () => {
    expect(rows([thread("child", 1, "archived-source")])).toEqual([
      { id: "child", depth: 1, startsAtParent: true, rails: [] },
    ]);
  });

  it("does not skip an absent middle thread to attach a grandchild to an ancestor", () => {
    expect(rows([thread("A", 3, null), thread("C", 1, "B")])).toEqual([
      { id: "A", depth: 1, startsAtParent: true, rails: [] },
      { id: "C", depth: 1, startsAtParent: false, rails: [] },
    ]);
  });

  it("keeps descendants under a visible source when an earlier source is absent", () => {
    expect(rows([thread("Y", 2, "missing-X"), thread("Z", 1, "Y")])).toEqual([
      { id: "Y", depth: 1, startsAtParent: true, rails: [] },
      { id: "Z", depth: 2, startsAtParent: true, rails: [] },
    ]);
  });

  it.each(["other-bot", "unknown"])(
    "puts a source outside this bot's input (%s) directly under the bot",
    (origin) => {
      expect(rows([thread("child", 1, origin)])).toEqual([
        { id: "child", depth: 1, startsAtParent: true, rails: [] },
      ]);
    },
  );

  it("draws self references and a two-thread loop once each under the bot", () => {
    expect(
      rows([
        thread("self", 3, "self"),
        thread("loop-a", 2, "loop-b"),
        thread("loop-b", 1, "loop-a"),
      ]),
    ).toEqual([
      { id: "self", depth: 1, startsAtParent: true, rails: [] },
      { id: "loop-a", depth: 1, startsAtParent: false, rails: [] },
      { id: "loop-b", depth: 1, startsAtParent: false, rails: [] },
    ]);
  });

  it("puts every row under the bot when its chain enters a loop", () => {
    const result = rows([
      thread("C", 3, "A"),
      thread("A", 2, "B"),
      thread("B", 1, "A"),
    ]);
    expect(result).toEqual([
      { id: "C", depth: 1, startsAtParent: true, rails: [] },
      { id: "A", depth: 1, startsAtParent: false, rails: [] },
      { id: "B", depth: 1, startsAtParent: false, rails: [] },
    ]);
  });

  it("rejects a source with a conflicting known host or owner, but allows incomplete identity", () => {
    const conflicts = [
      [
        "different host",
        withIdentity(thread("source-host", 2, null), "host-a", "viewer"),
        withIdentity(
          thread("child-host", 1, "source-host"),
          "host-b",
          "viewer",
        ),
      ],
      [
        "different owner",
        withIdentity(thread("source-owner", 2, null), "host", "owner-a"),
        withIdentity(
          thread("child-owner", 1, "source-owner"),
          "host",
          "owner-b",
        ),
      ],
    ] as const;
    for (const [label, source, child] of conflicts) {
      expect(
        rows([source, child]).map(({ id, depth }) => ({ id, depth })),
        label,
      ).toEqual(
        expect.arrayContaining([
          { id: source.chat.id, depth: 1 },
          { id: child.chat.id, depth: 1 },
        ]),
      );
    }

    const incompleteSources = [
      withIdentity(thread("unknown-host", 2, null), null, "viewer"),
      withIdentity(thread("unknown-owner", 2, null), "host", null),
    ];
    const incompleteChildren = [
      withIdentity(
        thread("child-of-unknown-host", 1, "unknown-host"),
        "other-host",
        "viewer",
      ),
      withIdentity(
        thread("child-of-unknown-owner", 1, "unknown-owner"),
        "host",
        "other-owner",
      ),
    ];
    expect(
      rows([...incompleteSources, ...incompleteChildren]).map(
        ({ id, depth }) => ({
          id,
          depth,
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        { id: "unknown-host", depth: 1 },
        { id: "child-of-unknown-host", depth: 2 },
        { id: "unknown-owner", depth: 1 },
        { id: "child-of-unknown-owner", depth: 2 },
      ]),
    );
  });

  it("keeps absent and null origins flat alongside nested threads", () => {
    expect(
      rows([
        thread("parent", 3, null),
        thread("child", 2, "parent"),
        thread("no-origin", 1, undefined),
      ]),
    ).toEqual([
      { id: "parent", depth: 1, startsAtParent: true, rails: [] },
      { id: "child", depth: 2, startsAtParent: true, rails: [1] },
      { id: "no-origin", depth: 1, startsAtParent: false, rails: [] },
    ]);
  });

  it("orders siblings by newest start in each branch, then by id", () => {
    expect(
      rows([
        thread("branch-a", 2, null),
        thread("child-of-b", 3, "branch-b"),
        thread("grandchild-of-b", 9, "child-of-b"),
        thread("branch-b", 1, null),
        thread("z-tie", 5, null),
        thread("a-tie", 5, null),
      ]),
    ).toEqual([
      { id: "branch-b", depth: 1, startsAtParent: true, rails: [] },
      { id: "child-of-b", depth: 2, startsAtParent: true, rails: [1] },
      { id: "grandchild-of-b", depth: 3, startsAtParent: true, rails: [1] },
      { id: "a-tie", depth: 1, startsAtParent: false, rails: [] },
      { id: "z-tie", depth: 1, startsAtParent: false, rails: [] },
      { id: "branch-a", depth: 1, startsAtParent: false, rails: [] },
    ]);
  });

  it("does not count a filtered-out newest descendant in a branch", () => {
    expect(
      rows([
        thread("branch-a", 1, null),
        thread("branch-a-child", 10, "branch-a"),
        thread("branch-b", 2, null),
      ]),
    ).toEqual([
      { id: "branch-a", depth: 1, startsAtParent: true, rails: [] },
      { id: "branch-a-child", depth: 2, startsAtParent: true, rails: [1] },
      { id: "branch-b", depth: 1, startsAtParent: false, rails: [] },
    ]);
    expect(
      rows([thread("branch-a", 1, null), thread("branch-b", 2, null)]),
    ).toEqual([
      { id: "branch-b", depth: 1, startsAtParent: true, rails: [] },
      { id: "branch-a", depth: 1, startsAtParent: false, rails: [] },
    ]);
  });

  it("keeps an ancestor rail through a deeper branch when a later sibling follows", () => {
    expect(
      rows([
        thread("parent", 4, null),
        thread("first-child", 3, "parent"),
        thread("grandchild", 2, "first-child"),
        thread("later-child", 1, "parent"),
        thread("later-root", 0, null),
      ]),
    ).toEqual([
      { id: "parent", depth: 1, startsAtParent: true, rails: [] },
      { id: "first-child", depth: 2, startsAtParent: true, rails: [1] },
      { id: "grandchild", depth: 3, startsAtParent: true, rails: [1, 2] },
      { id: "later-child", depth: 2, startsAtParent: false, rails: [1] },
      { id: "later-root", depth: 1, startsAtParent: false, rails: [] },
    ]);
  });
});
