import { describe, expect, it } from "vitest";
import {
  beforeNowPairs,
  type BeforeNowChat,
  type BeforeNowPair,
} from "@/components/migration-lesson/before-now-pairs";
import {
  JUST_OPENED,
  NOTHING_LIT_OR_OPEN,
  type BeforeNowSide,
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

function groupPair(options: {
  readonly oldWorkers: number;
  readonly promotedWorkers: readonly number[];
}): readonly BeforeNowChat[] {
  const parent = chat("parent", "bot", null);
  const oldChildren = Array.from({ length: options.oldWorkers }, (_, index) => {
    const id = `parent-worker-${String(index + 1)}`;
    const promoted = options.promotedWorkers.includes(index + 1);
    return {
      ...chat(id, promoted ? "bot" : "worker", "parent"),
      ...(promoted ? { isUnder: null } : {}),
    };
  });
  const promotedChildren = options.promotedWorkers.flatMap((botNumber) => {
    const id = `parent-worker-${String(botNumber)}`;
    const count = botNumber === options.promotedWorkers[0] ? 60 : 20;
    return Array.from({ length: count }, (_, index) =>
      chat(`${id}-child-${String(index + 1)}`, "worker", id),
    );
  });
  return [parent, ...oldChildren, ...promotedChildren];
}

function firstGroup(pairs: readonly BeforeNowPair[]): BeforeNowPair {
  return pairs[0];
}

describe("before and now list state", () => {
  it("keeps the 12 shown chats when a 13th arrives", () => {
    const before = beforeNowPairs(oldGroup(12));
    const list = workersOf(firstGroup(before).now[0]);
    const state = withSeen(
      {
        ...NOTHING_LIT_OR_OPEN,
        open: new Map([[list.topId, JUST_OPENED]]),
      },
      before,
      true,
    );
    const after = beforeNowPairs(oldGroup(13));
    const next = withSeen(state, after, true);

    expect(
      ids(shownRows(next, workersOf(firstGroup(after).now[0]))),
    ).toHaveLength(13);
  });

  it("keeps 100 shown chats when a new chat is inserted before them", () => {
    const before = beforeNowPairs(oldGroup(340));
    const top = firstGroup(before);
    const list = workersOf(top.now[0]);
    const initially = {
      ...NOTHING_LIT_OR_OPEN,
      foldsBefore: true,
      open: new Map([
        [
          list.topId,
          {
            chats: new Set(
              Array.from(
                { length: 100 },
                (_, index) => `worker-${String(index + 1)}`,
              ),
            ),
            whole: new Set<BeforeNowSide>(),
          },
        ],
      ]),
    };
    const listAfter = [
      top.now[0].top,
      chat("new-worker", "worker", "bot"),
      ...oldGroup(340).slice(1),
    ];
    const after = beforeNowPairs(listAfter);
    const next = withSeen(initially, after, true);
    const shown = shownRows(next, workersOf(firstGroup(after).now[0]));

    expect(ids(shown)).toContain("worker-100");
    expect(ids(shown)).toContain("new-worker");
    expect(shown.more).toBe(240);
  });

  it("opens an empty list to its first ten when its chats arrive", () => {
    const empty = beforeNowPairs([chat("bot", "bot", null)]);
    const emptyList = workersOf(firstGroup(empty).now[0]);
    const state = withSeen(
      {
        ...NOTHING_LIT_OR_OPEN,
        open: new Map([[emptyList.topId, JUST_OPENED]]),
      },
      empty,
      true,
    );
    const later = beforeNowPairs(oldGroup(340));
    const next = withSeen(state, later, true);
    const list = workersOf(firstGroup(later).now[0]);

    expect(shownRows(next, list).rows).toHaveLength(10);
    expect(shownRows(next, list).more).toBe(330);
    expect(firstGroup(empty).now[0].workers).toHaveLength(0);
  });

  it("keeps an unknown chat on Now after its role arrives", () => {
    const base = firstGroup(beforeNowPairs(oldGroup(60)));
    const unknown = { ...chat("late", "not-known", "bot"), isNew: true };
    const before = {
      ...base,
      before: [
        ...base.before.slice(0, 4),
        { chat: unknown, depth: 0 },
        ...base.before.slice(4),
      ],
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
    const pair = {
      ...before,
      now: before.now.map((group) => ({
        ...group,
        workers: nowRows.map((row) => ({ chat: row, depth: 0 })),
      })),
    };
    const nowList = workersOf(pair.now[0]);
    const state = withSeen(
      {
        ...NOTHING_LIT_OR_OPEN,
        open: new Map([["bot", JUST_OPENED]]),
      },
      [pair],
      true,
    );
    const knownRows = nowRows.map((row) =>
      row.id === "late"
        ? { ...row, kind: "worker" as const, isNew: false }
        : row,
    );
    const knownPair = {
      ...pair,
      now: pair.now.map((group) => ({
        ...group,
        workers: knownRows.map((row) => ({ chat: row, depth: 0 })),
      })),
    };
    const next = withSeen(state, [knownPair], true);

    expect(ids(shownRows(next, workersOf(knownPair.now[0])))).toContain("late");
    expect(nowList.topId).toBe("bot");
  });

  it("shows 50 more at a time and gives both sides the same final chats", () => {
    const pairs = beforeNowPairs(oldGroup(160));
    const pair = firstGroup(pairs);
    const before = oldChatsInside(pair);
    const now = workersOf(pair.now[0]);
    let state = withToggled(NOTHING_LIT_OR_OPEN, now);
    const counts: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      state = withMoreShown(state, now);
      counts.push(shownRows(state, now).rows.length);
    }

    expect(counts).toEqual([60, 110, 160]);
    expect(shownRows(state, now).more).toBe(0);
    expect(ids(shownRows(state, before))).toEqual(ids(shownRows(state, now)));
  });

  it("shows more under a second bot without changing Before or the first bot", () => {
    const pairs = beforeNowPairs(
      groupPair({ oldWorkers: 60, promotedWorkers: [1, 35] }),
    );
    const parent = firstGroup(pairs);
    const firstBot = required(
      parent.now.find(({ top }) => top.id === "parent-worker-1"),
    );
    const secondBot = required(
      parent.now.find(({ top }) => top.id === "parent-worker-35"),
    );
    const beforeList = oldChatsInside(parent);
    const firstList = workersOf(firstBot);
    const secondList = workersOf(secondBot);
    let state = withToggled(
      { ...NOTHING_LIT_OR_OPEN, foldsBefore: true },
      beforeList,
    );
    state = withToggled(state, firstList);
    state = withToggled(state, secondList);
    const beforeRows = ids(shownRows(state, beforeList));
    const firstRows = ids(shownRows(state, firstList));

    state = withMoreShown(state, secondList);

    expect(ids(shownRows(state, secondList))).toEqual(
      Array.from(
        { length: 20 },
        (_, index) => `parent-worker-35-child-${String(index + 1)}`,
      ),
    );
    expect(ids(shownRows(state, beforeList))).toEqual(beforeRows);
    expect(ids(shownRows(state, firstList))).toEqual(firstRows);
  });

  it("opens and folds one shared list from either side and shares shown rows", () => {
    const pairs = beforeNowPairs(oldGroup(60));
    const pair = firstGroup(pairs);
    const before = oldChatsInside(pair);
    const now = workersOf(pair.now[0]);
    let state = withToggled(NOTHING_LIT_OR_OPEN, before);

    expect(state.open.has(before.topId)).toBe(true);
    expect(state.open.has(now.topId)).toBe(true);
    expect(ids(shownRows(state, before))).toEqual(ids(shownRows(state, now)));
    state = withMoreShown(state, now);
    expect(ids(shownRows(state, before))).toEqual(ids(shownRows(state, now)));
    expect(shownRows(state, before).rows).toHaveLength(60);
    state = withToggled(state, before);
    expect(state.open.has(now.topId)).toBe(false);
    state = withToggled(state, now);
    expect(state.open.has(before.topId)).toBe(true);
    expect(shownRows(state, before).rows).toHaveLength(10);
  });

  it("folds Before once, based on the first chats in the window", () => {
    const start51 = beforeNowPairs(oldGroup(50));
    const start50 = beforeNowPairs(oldGroup(49));
    const folded = withSeen(NOTHING_LIT_OR_OPEN, start51, true);
    const unfolded = withSeen(NOTHING_LIT_OR_OPEN, start50, true);

    const downTo50 = beforeNowPairs(oldGroup(49));
    const backTo51 = beforeNowPairs(oldGroup(50));
    const upTo51 = beforeNowPairs(oldGroup(50));

    expect(foldsBefore(folded, start51)).toBe(true);
    expect(foldsBefore(withSeen(folded, downTo50, true), downTo50)).toBe(true);
    expect(
      foldsBefore(
        withSeen(withSeen(folded, downTo50, true), backTo51, true),
        backTo51,
      ),
    ).toBe(true);
    expect(foldsBefore(unfolded, start50)).toBe(false);
    expect(foldsBefore(withSeen(unfolded, upTo51, true), upTo51)).toBe(false);
  });

  it("waits for the complete list before settling whether Before starts folded", () => {
    const twenty = beforeNowPairs(oldGroup(19));
    const sixty = beforeNowPairs(oldGroup(59));
    const fifty = beforeNowPairs(oldGroup(49));
    const partial = withSeen(NOTHING_LIT_OR_OPEN, twenty, false);
    expect(partial.foldsBefore).toBeNull();
    expect(foldsBefore(partial, twenty)).toBe(false);

    const settledFolded = withSeen(partial, sixty, false);
    expect(settledFolded.foldsBefore).toBe(true);
    expect(foldsBefore(withSeen(settledFolded, fifty, false), fifty)).toBe(
      true,
    );

    const settledOpen = withSeen(NOTHING_LIT_OR_OPEN, twenty, true);
    expect(settledOpen.foldsBefore).toBe(false);
    expect(foldsBefore(withSeen(settledOpen, sixty, false), sixty)).toBe(false);
  });

  it("keeps a lit worker visible past the first ten", () => {
    const pairs = beforeNowPairs(oldGroup(340));
    const pair = firstGroup(pairs);
    const workers = workersOf(pair.now[0]);
    const lit = withLit(NOTHING_LIT_OR_OPEN, pairs, {
      chatId: "worker-200",
      from: "now",
    });

    expect(ids(shownRows(lit, workers))).toEqual([
      ...Array.from(
        { length: 10 },
        (_, index) => `worker-${String(index + 1)}`,
      ),
      "worker-200",
    ]);
    expect(shownRows(lit, workers).more).toBe(329);
    expect(ids(shownRows(lit, oldChatsInside(pair)))).toContain("worker-200");
  });

  it("gives each change a fresh scroll target and clears it when lit", () => {
    const pairs = beforeNowPairs(oldGroup(340));
    const list = workersOf(firstGroup(pairs).now[0]);
    const changed = withChanged(NOTHING_LIT_OR_OPEN, pairs, "worker-200");
    const changedAgain = withChanged(changed, pairs, "worker-200");
    const lit = withLit(changedAgain, pairs, {
      chatId: "worker-200",
      from: "now",
    });

    expect(changedAgain.sought).not.toBe(changed.sought);
    expect(ids(shownRows(changed, list))).toEqual([
      ...Array.from(
        { length: 10 },
        (_, index) => `worker-${String(index + 1)}`,
      ),
      "worker-200",
    ]);
    expect(shownRows(changed, list).more).toBe(329);
    expect(shownRows(lit, list).rows).toHaveLength(11);
    expect(changedAgain.sought).toEqual({ chatId: "worker-200" });
    expect(lit.sought).toBeNull();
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
    const first = workersOf(firstGroup(pairs).now[0]);
    const second = workersOf(required(pairs[1]).now[0]);
    let state = withToggled(NOTHING_LIT_OR_OPEN, first);
    state = withToggled(state, second);
    state = withMoreShown(state, second);
    state = withToggled(state, first);
    expect(shownRows(state, second).rows).toHaveLength(60);
  });

  it("folding and reopening 100 workers resets the shown count to ten", () => {
    const pairs = beforeNowPairs(oldGroup(100));
    const list = workersOf(firstGroup(pairs).now[0]);
    let state = withToggled(NOTHING_LIT_OR_OPEN, list);
    state = withMoreShown(state, list);
    state = withToggled(state, list);
    state = withToggled(state, list);
    expect(shownRows(state, list).rows).toHaveLength(10);
  });

  it("keeps an archived ancestor with a changed worker after the first ten", () => {
    const chats = [
      chat("bot", "bot", null),
      ...Array.from({ length: 60 }, (_, index) =>
        chat(`worker-${String(index + 1)}`, "worker", "bot"),
      ),
      { ...chat("archived", "worker", "bot"), isArchived: true },
      chat("live", "worker", "archived"),
    ];
    const pairs = beforeNowPairs(chats);
    const parent = firstGroup(pairs);
    const now = workersOf(parent.now[0]);
    const state = withChanged(NOTHING_LIT_OR_OPEN, pairs, "live");
    const expected = [
      ...Array.from(
        { length: 10 },
        (_, index) => `worker-${String(index + 1)}`,
      ),
      "archived",
      "live",
    ];
    const beforeShown = shownRows(state, oldChatsInside(parent));
    const nowShown = shownRows(state, now);

    expect(ids(beforeShown)).toEqual(expected);
    expect(beforeShown.rows.map(({ depth }) => depth)).toEqual([
      ...Array.from({ length: 10 }, () => 1),
      1,
      2,
    ]);
    expect(beforeShown.more).toBe(50);
    expect(ids(nowShown)).toEqual(expected);
    expect(nowShown.rows.map(({ depth }) => depth)).toEqual([
      ...Array.from({ length: 10 }, () => 0),
      0,
      1,
    ]);
    expect(nowShown.more).toBe(50);
    expect(
      beforeShown.rows.filter(({ chat: row }) => !row.isArchived),
    ).toHaveLength(11);
    expect(
      nowShown.rows.filter(({ chat: row }) => !row.isArchived),
    ).toHaveLength(11);
  });

  it("keeps every ancestor of a pressed deep worker without keeping other rows", () => {
    const chats = [
      chat("bot", "bot", null),
      ...Array.from({ length: 60 }, (_, index) =>
        chat(`worker-${String(index + 1)}`, "worker", "bot"),
      ),
      chat("live", "worker", "bot"),
      chat("deep", "worker", "live"),
      chat("deeper", "worker", "deep"),
    ];
    const pairs = beforeNowPairs(chats);
    const parent = firstGroup(pairs);
    const now = workersOf(parent.now[0]);
    const state = withLit(NOTHING_LIT_OR_OPEN, pairs, {
      chatId: "deeper",
      from: "now",
    });
    const expected = [
      ...Array.from(
        { length: 10 },
        (_, index) => `worker-${String(index + 1)}`,
      ),
      "live",
      "deep",
      "deeper",
    ];
    const beforeShown = shownRows(state, oldChatsInside(parent));
    const nowShown = shownRows(state, now);
    const withoutKeptRow = shownRows(
      { ...NOTHING_LIT_OR_OPEN, open: new Map([[now.topId, JUST_OPENED]]) },
      now,
    );

    expect(ids(nowShown)).toEqual(expected);
    expect(nowShown.rows.map(({ depth }) => depth)).toEqual([
      ...Array.from({ length: 10 }, () => 0),
      0,
      1,
      2,
    ]);
    expect(nowShown.more).toBe(50);
    expect(ids(beforeShown)).toEqual(expected);
    expect(beforeShown.rows.map(({ depth }) => depth)).toEqual([
      ...Array.from({ length: 10 }, () => 1),
      1,
      2,
      3,
    ]);
    expect(beforeShown.more).toBe(50);
    expect(ids(withoutKeptRow)).toEqual(
      Array.from({ length: 10 }, (_, index) => `worker-${String(index + 1)}`),
    );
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
    const pair = firstGroup(pairs);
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
    const state = withToggled(NOTHING_LIT_OR_OPEN, list);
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
    const parent = firstGroup(pairs);
    const promoted = required(
      parent.now.find(({ top }) => top.id === "promoted"),
    );

    expect(changed.open.has("parent")).toBe(true);
    expect(changed.open.has(workersOf(promoted).topId)).toBe(true);
    expect(ids(shownRows(changed, workersOf(promoted)))).toContain(
      "worker-200",
    );
  });

  it("shows the last press on one of three bots without changing the other lists or Before", () => {
    const pairs = beforeNowPairs(
      groupPair({ oldWorkers: 80, promotedWorkers: [1, 35, 65] }),
    );
    const parent = firstGroup(pairs);
    const before = oldChatsInside(parent);
    const target = workersOf(
      required(parent.now.find(({ top }) => top.id === "parent-worker-1")),
    );
    const others = [35, 65].map((id) =>
      workersOf(
        required(
          parent.now.find(
            ({ top }) => top.id === `parent-worker-${String(id)}`,
          ),
        ),
      ),
    );
    let state = withToggled(
      { ...NOTHING_LIT_OR_OPEN, foldsBefore: true },
      before,
    );
    state = withToggled(state, target);
    for (const list of others) state = withToggled(state, list);
    const beforeRows = ids(shownRows(state, before));
    const otherRows = others.map((list) => ids(shownRows(state, list)));

    state = withMoreShown(state, target);

    expect(shownRows(state, target).rows).toHaveLength(60);
    expect(ids(shownRows(state, before))).toEqual(beforeRows);
    expect(others.map((list) => ids(shownRows(state, list)))).toEqual(
      otherRows,
    );
    expect(otherRows.map((rows) => rows.length)).toEqual([10, 10]);
  });
});
