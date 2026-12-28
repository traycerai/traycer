import { describe, expect, it } from "vitest";
import {
  beforeNowPairs,
  type BeforeNowChat,
  type BeforeNowPair,
} from "@/components/migration-lesson/before-now-pairs";
import {
  NOTHING_LIT_OR_OPEN,
  oldChatsInside,
  shownRows,
  withChanged,
  withLit,
  withMoreShown,
  withSeen,
  withToggled,
  workersOf,
} from "@/components/migration-lesson/before-now-state";

function chat(
  id: string,
  kind: BeforeNowChat["kind"],
  wasUnder: string | null,
): BeforeNowChat {
  return {
    id,
    name: id,
    appearance: null,
    wasUnder,
    kind,
    isUnder: wasUnder,
    threadOf: null,
    isNew: false,
    isArchived: false,
  };
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing test item");
  return value;
}

function oldGroup(count: number): readonly BeforeNowChat[] {
  return [
    chat("bot", "bot", null),
    ...Array.from({ length: count }, (_, index) =>
      chat(`worker-${String(index + 1)}`, "worker", "bot"),
    ),
  ];
}

function ids(shown: {
  readonly rows: readonly { readonly chat: BeforeNowChat }[];
}): string[] {
  return shown.rows.map(({ chat: row }) => row.id);
}

function pairWithWorkers(
  pair: BeforeNowPair,
  workers: readonly BeforeNowChat[],
): BeforeNowPair {
  const now = pair.now.map((group) => ({
    ...group,
    workers: workers.map((row) => ({ chat: row, depth: 0 })),
  }));
  return { ...pair, now };
}

describe("before and now list state", () => {
  it("keeps the 12 shown chats when a 13th arrives", () => {
    const before = beforeNowPairs(oldGroup(12));
    const state = withSeen(
      { ...NOTHING_LIT_OR_OPEN, open: new Set(["now bot"]) },
      before,
    );
    const after = beforeNowPairs(oldGroup(13));
    const next = withSeen(state, after);

    expect(ids(shownRows(next, workersOf(after[0].now[0])))).toHaveLength(13);
  });

  it("keeps 100 shown chats when a new chat is inserted before them", () => {
    const before = beforeNowPairs(oldGroup(340));
    const initially = {
      ...NOTHING_LIT_OR_OPEN,
      open: new Set(["now bot"]),
      seen: new Set(
        Array.from(
          { length: 100 },
          (_, index) => `now worker-${String(index + 1)}`,
        ),
      ),
    };
    const list = [
      before[0].now[0].top,
      chat("new-worker", "worker", "bot"),
      ...oldGroup(340).slice(1),
    ];
    const after = beforeNowPairs(list);
    const next = withSeen(initially, after);
    const shown = shownRows(next, workersOf(after[0].now[0]));

    expect(shown.rows.map(({ chat: row }) => row.id)).toContain("worker-100");
    expect(shown.rows.map(({ chat: row }) => row.id)).toContain("new-worker");
    expect(shown.more).toBe(240);
  });

  it("opens an empty list to its first ten when its chats arrive", () => {
    const empty = beforeNowPairs([chat("bot", "bot", null)]);
    const state = { ...NOTHING_LIT_OR_OPEN, open: new Set(["now bot"]) };
    const later = beforeNowPairs(oldGroup(340));
    const next = withSeen(state, later);

    expect(shownRows(next, workersOf(later[0].now[0])).rows).toHaveLength(10);
    expect(next.whole.has("now bot")).toBe(false);
    expect(empty[0].now[0].workers).toHaveLength(0);
  });

  it("keeps an unknown chat on Now after its role arrives", () => {
    const unknown = { ...chat("late", "not-known", "bot"), isNew: true };
    const before = [
      pairWithWorkers(beforeNowPairs([chat("bot", "bot", null)])[0], [unknown]),
    ];
    const state = withSeen(
      { ...NOTHING_LIT_OR_OPEN, open: new Set(["now bot"]) },
      before,
    );
    const known = [
      pairWithWorkers(beforeNowPairs([chat("bot", "bot", null)])[0], [
        { ...unknown, kind: "worker", isUnder: "bot" },
      ]),
    ];
    const next = withSeen(state, known);

    expect(state.seen.has("now late")).toBe(true);
    expect(next.seen.has("now late")).toBe(true);
  });

  it("shows 50 more at a time and gives both sides the same final chats", () => {
    const chats = oldGroup(160);
    const pairs = beforeNowPairs(chats);
    let state = withToggled(
      NOTHING_LIT_OR_OPEN,
      pairs,
      workersOf(pairs[0].now[0]),
    );
    const list = workersOf(pairs[0].now[0]);
    const counts: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      state = withMoreShown(state, pairs, list);
      counts.push(shownRows(state, list).rows.length);
    }

    expect(counts).toEqual([60, 110, 160]);
    expect(shownRows(state, list).more).toBe(0);
    expect(ids(shownRows(state, oldChatsInside(pairs[0])))).toEqual(
      ids(shownRows(state, list)),
    );
  });

  it("opens Before with the workers when a promoted bot has 20 workers", () => {
    const chats = [
      chat("parent", "bot", null),
      ...Array.from({ length: 55 }, (_, index) => {
        const id = `child-${String(index + 1)}`;
        return index === 0
          ? { ...chat(id, "bot", "parent"), isUnder: null }
          : chat(id, "worker", "parent");
      }),
      ...Array.from({ length: 20 }, (_, index) =>
        chat(`promoted-worker-${String(index + 1)}`, "worker", "child-1"),
      ),
    ];
    const pairs = beforeNowPairs(chats);
    const parentPair = required(pairs.find(({ id }) => id === "parent"));
    const promoted = required(
      parentPair.now.find(({ top }) => top.id === "child-1"),
    );
    const state = withMoreShown(
      { ...NOTHING_LIT_OR_OPEN, open: new Set(["now child-1"]) },
      pairs,
      workersOf(promoted),
    );

    expect(state.open.has("before parent")).toBe(true);
    expect(shownRows(state, workersOf(promoted)).rows).toHaveLength(20);
  });

  it("folds one list without taking another open list's shown chats", () => {
    const chats = [
      chat("first", "bot", null),
      ...Array.from({ length: 15 }, (_, index) =>
        chat(`a-${index}`, "worker", "first"),
      ),
      chat("second", "bot", null),
      ...Array.from({ length: 15 }, (_, index) =>
        chat(`b-${index}`, "worker", "second"),
      ),
    ];
    const pairs = beforeNowPairs(chats);
    const first = workersOf(pairs[0].now[0]);
    const second = workersOf(pairs[1].now[0]);
    const open = withToggled(
      { ...NOTHING_LIT_OR_OPEN, open: new Set([first.key, second.key]) },
      pairs,
      first,
    );

    expect(open.open.has(first.key)).toBe(false);
    expect(ids(shownRows(open, second))).toHaveLength(10);
    const reopened = withToggled(open, pairs, first);
    expect(ids(shownRows(reopened, first))).toHaveLength(10);
  });

  it("gives each change a fresh scroll target and clears it when lit", () => {
    const pairs = beforeNowPairs(oldGroup(20));
    const changed = withChanged(NOTHING_LIT_OR_OPEN, pairs, "worker-15");
    const changedAgain = withChanged(changed, pairs, "worker-15");
    const lit = withLit(changedAgain, pairs, {
      chatId: "worker-15",
      from: "now",
    });

    expect(changedAgain.sought).not.toBe(changed.sought);
    expect(changedAgain.sought).toEqual({ chatId: "worker-15" });
    expect(lit.sought).toBeNull();
  });

  it("folds Before above 50 old chats, excludes a grey parent from the count, and keeps 12 workers open", () => {
    const fifty = beforeNowPairs(oldGroup(49));
    const fiftyOne = beforeNowPairs(oldGroup(50));
    expect(fifty[0].before).toHaveLength(50);
    expect(fiftyOne[0].before).toHaveLength(51);

    const withGreyParent = beforeNowPairs([
      chat("bot", "bot", null),
      {
        ...chat("grey", "worker", "bot"),
        isUnder: "worker-12",
        isArchived: true,
      },
      ...Array.from({ length: 12 }, (_, index) =>
        chat(`worker-${String(index + 1)}`, "worker", "bot"),
      ),
    ]);
    const pair = withGreyParent[0];
    const state = withToggled(
      NOTHING_LIT_OR_OPEN,
      withGreyParent,
      workersOf(pair.now[0]),
    );
    const shown = shownRows(state, workersOf(pair.now[0]));

    expect(shown.rows.map(({ chat: row }) => row.id)).toHaveLength(12);
    expect(shown.more).toBe(0);
  });
});
