import { describe, expect, it } from "vitest";
import {
  beforeNowPairs,
  type BeforeNowChat,
  type BeforeNowPair,
} from "@/components/migration-lesson/before-now-pairs";
import {
  NOTHING_LIT_OR_OPEN,
  foldsBefore,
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
    const initiallySeen = withSeen(state, empty);
    const later = beforeNowPairs(oldGroup(340));
    const next = withSeen(initiallySeen, later);

    expect(shownRows(next, workersOf(later[0].now[0])).rows).toHaveLength(10);
    expect(next.whole.has("now bot")).toBe(false);
    expect(empty[0].now[0].workers).toHaveLength(0);
  });

  it("keeps an unknown chat on Now after its role arrives", () => {
    const base = beforeNowPairs(oldGroup(60))[0];
    const unknown = { ...chat("late", "not-known", "bot"), isNew: true };
    const beforeRow = { chat: unknown, depth: 0 };
    const before = {
      ...base,
      before: [...base.before.slice(0, 4), beforeRow, ...base.before.slice(4)],
    };
    const nowRows = [
      ...Array.from({ length: 14 }, (_, index) =>
        chat(`now-${String(index + 1)}`, "worker", "bot"),
      ),
      unknown,
      ...Array.from({ length: 45 }, (_, index) =>
        chat(`tail-${String(index + 1)}`, "worker", "bot"),
      ),
    ];
    const unknownPair = pairWithWorkers(before, nowRows);
    const open = {
      ...NOTHING_LIT_OR_OPEN,
      open: new Set(["before bot", "now bot"]),
    };
    const state = withSeen(open, [unknownPair]);
    const knownRows = nowRows.map((row) =>
      row.id === "late"
        ? { ...row, kind: "worker" as const, isNew: false }
        : row,
    );
    const knownPair = pairWithWorkers(unknownPair, knownRows);
    const next = withSeen(state, [knownPair]);

    expect(state.seen.has("before late")).toBe(true);
    expect(next.seen.has("now late")).toBe(true);
    expect(
      shownRows(next, workersOf(knownPair.now[0])).rows.map(
        ({ chat: row }) => row.id,
      ),
    ).toContain("late");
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
    expect(
      ids(shownRows(state, oldChatsInside(parentPair))).filter((id) =>
        id.startsWith("promoted-worker-"),
      ),
    ).toEqual(
      Array.from(
        { length: 20 },
        (_, index) => `promoted-worker-${String(index + 1)}`,
      ),
    );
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
    const pairs = beforeNowPairs(oldGroup(340));
    const changed = withChanged(NOTHING_LIT_OR_OPEN, pairs, "worker-200");
    const changedAgain = withChanged(changed, pairs, "worker-200");
    const lit = withLit(changedAgain, pairs, {
      chatId: "worker-200",
      from: "now",
    });

    expect(changedAgain.sought).not.toBe(changed.sought);
    expect(
      shownRows(changed, workersOf(pairs[0].now[0])).rows.map(
        ({ chat: row }) => row.id,
      ),
    ).toEqual([
      ...Array.from(
        { length: 10 },
        (_, index) => `worker-${String(index + 1)}`,
      ),
      "worker-200",
    ]);
    expect(shownRows(changed, workersOf(pairs[0].now[0])).more).toBe(329);
    expect(shownRows(lit, workersOf(pairs[0].now[0])).rows).toHaveLength(11);
    expect(changedAgain.sought).toEqual({ chatId: "worker-200" });
    expect(lit.sought).toBeNull();
  });

  it("keeps a lit worker visible past the first ten", () => {
    const pairs = beforeNowPairs(oldGroup(340));
    const workers = workersOf(pairs[0].now[0]);
    const open = withToggled(NOTHING_LIT_OR_OPEN, pairs, workers);
    const lit = withLit(open, pairs, { chatId: "worker-200", from: "now" });

    expect(ids(shownRows(lit, workers))).toEqual([
      ...Array.from(
        { length: 10 },
        (_, index) => `worker-${String(index + 1)}`,
      ),
      "worker-200",
    ]);
    expect(shownRows(lit, workers).more).toBe(329);
    expect(ids(shownRows(lit, oldChatsInside(pairs[0])))).toContain(
      "worker-200",
    );
  });

  it("shows the final old rows when the first of two promoted lists finishes", () => {
    const old = [
      chat("old-parent", "bot", null),
      { ...chat("first-promoted", "bot", "old-parent"), isUnder: null },
      ...Array.from({ length: 60 }, (_, index) =>
        chat(`first-worker-${String(index + 1)}`, "worker", "old-parent"),
      ),
      { ...chat("second-promoted", "bot", "old-parent"), isUnder: null },
      ...Array.from({ length: 20 }, (_, index) =>
        chat(`second-worker-${String(index + 1)}`, "worker", "old-parent"),
      ),
    ].map((row) => {
      if (row.id.startsWith("first-worker-"))
        return { ...row, isUnder: "first-promoted" };
      if (row.id.startsWith("second-worker-"))
        return { ...row, isUnder: "second-promoted" };
      return row;
    });
    const pairs = beforeNowPairs(old);
    const parent = required(pairs.find(({ id }) => id === "old-parent"));
    const promoted = required(
      parent.now.find(({ top }) => top.id === "first-promoted"),
    );
    const firstWorkers = workersOf(promoted);
    let state = withToggled(NOTHING_LIT_OR_OPEN, pairs, firstWorkers);
    state = withMoreShown(state, pairs, firstWorkers);
    const oldRows = shownRows(state, oldChatsInside(parent)).rows.map(
      ({ chat: row }) => row.id,
    );
    expect(oldRows).toContain("second-worker-20");
    expect(shownRows(state, oldChatsInside(parent)).more).toBe(0);
  });

  it("keeps another open list at 60 when its neighbor folds", () => {
    const chats = [
      ...oldGroup(100),
      chat("second", "bot", null),
      ...Array.from({ length: 100 }, (_, index) =>
        chat(`second-${String(index + 1)}`, "worker", "second"),
      ),
    ];
    const pairs = beforeNowPairs(chats);
    const first = workersOf(pairs[0].now[0]);
    const second = workersOf(pairs[1].now[0]);
    let state = withToggled(NOTHING_LIT_OR_OPEN, pairs, first);
    state = withToggled(state, pairs, second);
    state = withMoreShown(state, pairs, second);
    state = withToggled(state, pairs, first);
    expect(shownRows(state, second).rows).toHaveLength(60);
  });

  it("folding and reopening 100 workers resets the shown count to ten", () => {
    const pairs = beforeNowPairs(oldGroup(100));
    const list = workersOf(pairs[0].now[0]);
    let state = withToggled(NOTHING_LIT_OR_OPEN, pairs, list);
    state = withMoreShown(state, pairs, list);
    state = withToggled(state, pairs, list);
    state = withToggled(state, pairs, list);
    expect(shownRows(state, list).rows).toHaveLength(10);
  });

  it("keeps twelve visible workers when two of forty are grey", () => {
    const pairs = beforeNowPairs([chat("bot", "bot", null)]);
    const rows = [
      { ...chat("grey-1", "worker", "bot"), isArchived: true },
      { ...chat("grey-2", "worker", "bot"), isArchived: true },
      ...Array.from({ length: 40 }, (_, index) =>
        chat(`worker-${String(index + 1)}`, "worker", "bot"),
      ),
    ];
    const pair = pairWithWorkers(pairs[0], rows);
    const withGrey = [
      {
        ...pair,
        now: pair.now.map((group) => ({
          ...group,
          workers: rows.map((row) => ({ chat: row, depth: 0 })),
        })),
      },
    ];
    const list = workersOf(withGrey[0].now[0]);
    const state = withToggled(NOTHING_LIT_OR_OPEN, withGrey, list);
    const shown = shownRows(state, list);
    expect(shown.rows).toHaveLength(12);
    expect(shown.rows.filter(({ chat: row }) => !row.isArchived)).toHaveLength(
      10,
    );
    expect(shown.more).toBe(30);
  });

  it("opens folded worker and old lists for a changed worker", () => {
    const old = [
      chat("parent", "bot", null),
      ...Array.from({ length: 60 }, (_, index) =>
        chat(`old-${String(index + 1)}`, "worker", "parent"),
      ),
      chat("promoted", "bot", "parent"),
      ...Array.from({ length: 340 }, (_, index) =>
        chat(`worker-${String(index + 1)}`, "worker", "promoted"),
      ),
    ];
    const pairs = beforeNowPairs(old);
    const changed = withChanged(NOTHING_LIT_OR_OPEN, pairs, "worker-200");
    const promoted = required(
      pairs
        .find(({ id }) => id === "parent")
        ?.now.find(({ top }) => top.id === "promoted"),
    );
    expect(changed.open.has(workersOf(promoted).key)).toBe(true);
    expect(changed.open.has("before parent")).toBe(true);
    expect(
      shownRows(changed, workersOf(promoted)).rows.map(
        ({ chat: row }) => row.id,
      ),
    ).toContain("worker-200");
  });

  it("folds Before above 50 old chats, excludes a grey parent from the count, and keeps 12 workers open", () => {
    const fifty = beforeNowPairs(oldGroup(49));
    const fiftyOne = beforeNowPairs(oldGroup(50));
    expect(foldsBefore(fifty)).toBe(false);
    expect(foldsBefore(fiftyOne)).toBe(true);

    const withGreyParent = beforeNowPairs([
      chat("bot", "bot", null),
      { ...chat("grey-1", "worker", "bot"), isUnder: "bot", isArchived: true },
      { ...chat("active-1", "worker", "grey-1"), isUnder: "grey-1" },
      { ...chat("grey-2", "worker", "bot"), isUnder: "bot", isArchived: true },
      { ...chat("active-2", "worker", "grey-2"), isUnder: "grey-2" },
      ...Array.from({ length: 38 }, (_, index) =>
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
    expect(shown.more).toBe(30);
  });
});
