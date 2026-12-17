/**
 * Read-ahead in the index session: how far past its window a reader's level is
 * read, measured from reply times and movement (`lib/windowing/read-ahead.ts`),
 * through the real session and the fake lane. The clock is the test's: a reply
 * takes the time the test lets pass between a frame being sent and the lane
 * answering it.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  type EpicIndexFilter,
  type EpicIndexLevelKey,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  NO_FILTER,
  ROOT_LEVEL,
  SORT_BY_NAME,
  entryOf,
  indexStreamClientFactory,
  levelKey,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { canonicalIndexLevelKey, indexLevelOf } from "../artifact-index-store";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
  type IndexLevelHold,
} from "../artifact-index-session";

const EPIC_ID = "epic-read-ahead";

interface Range {
  readonly start: number;
  readonly count: number;
}

interface Rig {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  /** Sets the session's clock. */
  at(ms: number): void;
  /** Makes every read of the clock after this one move it on by `ms`. */
  tick(ms: number): void;
  /** Runs the coverage work the session scheduled. */
  settle(): void;
  /** Moves a hold's window at `ms` and runs the work it scheduled. */
  move(hold: IndexLevelHold, ms: number, start: number, end: number): void;
  /** Lets `after` pass, then the lane answers every frame it holds. */
  answerAfter(sentAt: number, after: number): void;
}

const openedSessions: ArtifactIndexSession[] = [];

function openRig(entries: readonly FakeIndexEntry[]): Rig {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
  lane.upsert(entries);
  const tasks: (() => void)[] = [];
  const clock = { ms: 0, step: 0 };
  const session = createArtifactIndexSession({
    epicId: EPIC_ID,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    now: () => {
      clock.ms += clock.step;
      return clock.ms;
    },
  });
  openedSessions.push(session);
  lane.flush();
  const settle = (): void => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) {
      task();
    }
  };
  return {
    lane,
    session,
    at: (ms) => {
      clock.ms = ms;
    },
    tick: (ms) => {
      clock.step = ms;
    },
    settle,
    move: (hold, ms, start, end) => {
      clock.ms = ms;
      hold.setWindow({ start, end });
      settle();
    },
    answerAfter: (sentAt, after) => {
      clock.ms = sentAt + after;
      lane.flush();
      settle();
    },
  };
}

/** The ranges of one level in the latest watch that declared it. */
function lastRanges(r: Rig, key: EpicIndexLevelKey): Range[] {
  const canonical = JSON.stringify(key);
  const frames = r.lane.session.sentOfKind("watch");
  for (const frame of [...frames].reverse()) {
    for (const level of frame.levels) {
      if (JSON.stringify(level.key) === canonical) {
        return level.ranges.map((range) => ({
          start: range.start,
          count: range.count,
        }));
      }
    }
  }
  return [];
}

function watchCount(r: Rig): number {
  return r.lane.session.sentOfKind("watch").length;
}

/** A folder of 600 files beside 1,000 root artifacts. */
const DOCS = levelKey(
  { kind: "folder", parent: { kind: "root" }, path: "docs" },
  SORT_BY_NAME,
  NO_FILTER,
);

function indexEntries(): FakeIndexEntry[] {
  const docs = Array.from({ length: 600 }, (_, index) => {
    const id = `d${String(index).padStart(4, "0")}`;
    return entryOf(id, { relativePath: `docs/${id}` });
  });
  return [...docs, ...rootEntries(1_000)];
}

afterEach(() => {
  for (const session of openedSessions.splice(0)) session.dispose();
});

interface Replies {
  /** How long the first reply, a read of the level's first page, takes. */
  readonly first: number;
  /** How long each reply to a page that extends the covered level takes. */
  readonly extensions: readonly number[];
}

/**
 * Reads the folder's first page, then extends it page by page, each reply
 * taking the time given, so the session has measured them. The reader moves
 * 60 to 80 rows between pages, a tenth of a second or more apart.
 */
function measureReplies(r: Rig, replies: Replies): IndexLevelHold {
  const docs = r.session.holdLevel(DOCS);
  r.move(docs, 0, 0, 30);
  r.answerAfter(0, replies.first);
  const windows = [
    { at: 200, start: 60, end: 90 },
    { at: 400, start: 140, end: 170 },
    { at: 600, start: 220, end: 250 },
  ];
  replies.extensions.forEach((ms, index) => {
    const step = windows[index];
    r.move(docs, step.at, step.start, step.end);
    r.answerAfter(step.at, ms);
  });
  return docs;
}

/**
 * A reader of the task root moves 170 rows over 100 ms from `from`, 120 of
 * them in the last 70 ms: its lead is 170 rows when the last reply took 100 ms or more, and
 * 80 when it took 70 ms or less. The range sizes the root is read in then say
 * which reply time the session holds.
 */
function rootPageRowsAfterMoving(r: Rig, from: number): readonly number[] {
  const root = r.session.holdLevel(ROOT_LEVEL);
  r.move(root, from, 0, 50);
  r.move(root, from + 30, 90, 140);
  r.move(root, from + 100, 170, 220);
  return [...new Set(lastRanges(r, ROOT_LEVEL).map((range) => range.count))];
}

describe("read-ahead before any reply on a connection", () => {
  it("reads pages of 100 rows with 40 rows beyond both edges of the window", () => {
    const r = openRig(indexEntries());
    const hold = r.session.holdLevel(ROOT_LEVEL);

    // 130..270 with 40 either side is 90..309: pages 0 to 3, though the
    // window itself is on pages 1 and 2.
    r.move(hold, 0, 130, 270);

    expect(lastRanges(r, ROOT_LEVEL)).toEqual([
      { start: 0, count: 100 },
      { start: 100, count: 100 },
      { start: 200, count: 100 },
      { start: 300, count: 100 },
    ]);
  });

  it("keeps the starting page however far the reader moves until a reply is measured", () => {
    const r = openRig(indexEntries());

    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([100]);
  });
});

describe("the reply time", () => {
  it("is seeded by the first reply to a range", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 100, extensions: [] });

    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([200]);
  });

  it("is the reply to a page that extends a covered level, over the first reply", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 100, extensions: [50] });

    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([100]);
  });

  it("is the longest reply to an extension", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 30, extensions: [40, 100, 60] });

    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([200]);
  });

  it("is not moved by a slow reply to a range that does not extend a covered level", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 30, extensions: [40] });
    // The task root is read for the first time, slowly: not an extension.
    const root = r.session.holdLevel(ROOT_LEVEL);
    r.move(root, 800, 0, 30);
    r.answerAfter(800, 400);

    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([100]);
  });
});

describe("a reply is timed from the moment its watch goes out", () => {
  it("times the reply to a watch that replaced a pending one from the later watch, not from the plan", () => {
    const r = openRig(indexEntries());
    const docs = r.session.holdLevel(DOCS);
    // Two pages asked at 0; page 0 alone asked again at 100, answered at 110.
    r.move(docs, 0, 60, 110);
    expect(lastRanges(r, DOCS)).toEqual([
      { start: 0, count: 100 },
      { start: 100, count: 100 },
    ]);
    r.move(docs, 100, 0, 30);
    expect(lastRanges(r, DOCS)).toEqual([{ start: 0, count: 100 }]);
    r.answerAfter(100, 10);

    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([100]);
  });

  it("times the coverage declared again on a new subscription from that declaration, not from when the reader last moved", () => {
    const r = openRig(indexEntries());
    const docs = r.session.holdLevel(DOCS);
    r.move(docs, 100, 0, 30);
    r.at(1_000);
    r.lane.session.drop();
    r.lane.session.connect();
    r.settle();
    r.answerAfter(1_000, 10);

    expect(rootPageRowsAfterMoving(r, 2_000)).toEqual([100]);
  });

  it("seeds the reply time of a new subscription from the declaration, though the reader did not move", () => {
    const r = openRig(indexEntries());
    const docs = r.session.holdLevel(DOCS);
    r.move(docs, 0, 0, 30);
    r.at(500);
    r.lane.session.drop();
    r.lane.session.connect();
    r.settle();
    r.answerAfter(500, 150);

    expect(rootPageRowsAfterMoving(r, 2_000)).toEqual([200]);
  });

  it("takes the first extension after a re-declaration over the re-declaration's reply, whichever is shorter", () => {
    const r = openRig(indexEntries());
    const docs = r.session.holdLevel(DOCS);
    r.move(docs, 0, 0, 30);
    r.at(500);
    r.lane.session.drop();
    r.lane.session.connect();
    r.settle();
    r.answerAfter(500, 150);
    // A page past what is read: an extension, answered faster.
    r.move(docs, 800, 60, 90);
    r.answerAfter(800, 20);

    expect(rootPageRowsAfterMoving(r, 2_000)).toEqual([100]);
  });

  it("times the reply to a page asked at a start it was asked at before, on a longer page", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 30, extensions: [40] });
    const level = levelKey(
      { kind: "root" },
      { field: "updated", direction: "desc" },
      NO_FILTER,
    );
    // One holder of the level asks start 200, another start 0.
    const low = r.session.holdLevel(level);
    const high = r.session.holdLevel(level);
    r.move(high, 9_000, 200, 230);
    r.answerAfter(9_000, 20);
    r.move(low, 10_000, 0, 1);
    r.answerAfter(10_000, 20);
    // Moving 101 rows within the 40 ms reply time grows the page to 200: the
    // same starts are asked again, as longer pages.
    r.move(low, 10_010, 1, 102);
    expect(lastRanges(r, level)).toEqual([
      { start: 0, count: 200 },
      { start: 200, count: 200 },
    ]);
    r.answerAfter(10_010, 500);

    // The reply time is 500 ms: a reader 100 rows ahead within it is read ahead
    // by 100 rows, which takes a second page of 200.
    const next = levelKey(
      { kind: "root" },
      { field: "created", direction: "desc" },
      NO_FILTER,
    );
    const holder = r.session.holdLevel(next);
    r.move(holder, 20_000, 0, 50);
    r.move(holder, 20_060, 50, 100);
    r.move(holder, 20_100, 100, 150);
    expect(lastRanges(r, next)).toEqual([
      { start: 0, count: 200 },
      { start: 200, count: 200 },
    ]);
  });

  it("times a reply the lane gives inside the send", () => {
    const r = openRig(indexEntries());
    r.lane.mode = "sync";
    const docs = r.session.holdLevel(DOCS);
    r.move(docs, 0, 130, 270);

    // The first watch is read with 40 rows beyond each edge. Its reply came
    // inside the send, so the flush its rows scheduled already reads the
    // window alone.
    const watches = r.lane.session.sentOfKind("watch");
    expect(watches[0].levels[0].ranges).toHaveLength(4);
    expect(lastRanges(r, DOCS)).toEqual([
      { start: 100, count: 100 },
      { start: 200, count: 100 },
    ]);
  });
});

describe("a reply that says nothing about reading further", () => {
  /** After a 30 ms first reply and a 40 ms extension, the reply time is 40 ms. */
  function measured(): { r: Rig; docs: IndexLevelHold } {
    const r = openRig(indexEntries());
    return { r, docs: measureReplies(r, { first: 30, extensions: [40] }) };
  }

  it("is not timed when the range is answered unchanged", () => {
    const { r, docs } = measured();
    // Page 0 leaves the plan with its rows held, and is read again on the way
    // back, where the lane answers it unchanged.
    r.move(docs, 300, 160, 190);
    expect(lastRanges(r, DOCS)).toEqual([
      { start: 100, count: 100 },
      { start: 200, count: 100 },
    ]);
    r.answerAfter(300, 40);
    r.move(docs, 500, 60, 90);
    expect(lastRanges(r, DOCS)).toEqual([{ start: 0, count: 100 }]);
    r.answerAfter(500, 500);

    expect(
      r.lane.session
        .deliveredOfKind("rangeUnchanged")
        .map((frame) => frame.start),
    ).toContain(0);
    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([100]);
  });

  it("is not timed when a level that changed is read again", () => {
    const r = openRig(indexEntries());
    const docs = measureReplies(r, { first: 30, extensions: [] });
    // The level changes, and the window moves to a page it did not read, before
    // the one flush: the re-read asks for a new page too.
    r.at(200);
    r.lane.upsert([entryOf("d9999", { relativePath: "docs/d9999" })]);
    const watches = watchCount(r);
    r.move(docs, 200, 60, 90);
    expect(watchCount(r)).toBe(watches + 1);
    expect(lastRanges(r, DOCS)).toEqual([
      { start: 0, count: 100 },
      { start: 100, count: 100 },
    ]);
    r.answerAfter(200, 450);

    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([100]);
  });

  it("is not timed when its page left the plan before the answer", () => {
    const r = openRig(indexEntries());
    const docs = measureReplies(r, { first: 30, extensions: [] });
    r.move(docs, 200, 60, 90);
    // The reader is back at the top before page 1 is answered.
    r.move(docs, 300, 0, 30);
    expect(lastRanges(r, DOCS)).toEqual([{ start: 0, count: 100 }]);
    r.answerAfter(300, 600);

    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([100]);
  });
});

describe("rows read beyond the window once a reply time is known", () => {
  /** A 50 ms reply time, and a reader of the task root. */
  function reader(): { r: Rig; root: IndexLevelHold } {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 50, extensions: [] });
    return { r, root: r.session.holdLevel(ROOT_LEVEL) };
  }

  it.each([
    { name: "30 rows", from: { start: 0, end: 40 }, pages: [0] },
    { name: "31 rows", from: { start: 0, end: 39 }, pages: [0, 100] },
  ])(
    "reads exactly the rows a reader moved forward past its window end: $name",
    ({ from, pages }) => {
      const { r, root } = reader();
      r.move(root, 1_000, from.start, from.end);

      r.move(root, 1_040, 20, 70);

      expect(lastRanges(r, ROOT_LEVEL)).toEqual(
        pages.map((start) => ({ start, count: 100 })),
      );
    },
  );

  it.each([
    { name: "20 rows", from: { start: 140, end: 200 }, pages: [100] },
    { name: "21 rows", from: { start: 141, end: 201 }, pages: [0, 100] },
  ])(
    "reads exactly the rows a reader moved back before its window start: $name",
    ({ from, pages }) => {
      const { r, root } = reader();
      r.move(root, 1_000, from.start, from.end);

      r.move(root, 1_040, 120, 180);

      expect(lastRanges(r, ROOT_LEVEL)).toEqual(
        pages.map((start) => ({ start, count: 100 })),
      );
    },
  );

  it("reads nothing beyond a window at rest", () => {
    const { r, root } = reader();

    r.move(root, 1_000, 40, 100);

    expect(lastRanges(r, ROOT_LEVEL)).toEqual([{ start: 0, count: 100 }]);
  });

  it("stops reading ahead once the reader stops", () => {
    const { r, root } = reader();
    r.move(root, 1_000, 10, 40);
    r.move(root, 1_040, 40, 100);
    expect(lastRanges(r, ROOT_LEVEL)).toEqual([
      { start: 0, count: 100 },
      { start: 100, count: 100 },
    ]);

    // Another hold schedules a flush long after the reader last moved.
    r.at(1_500);
    r.session.holdLevel(DOCS);
    r.settle();

    expect(lastRanges(r, ROOT_LEVEL)).toEqual([{ start: 0, count: 100 }]);
  });
});

describe("the page grows with the lead", () => {
  /** A 100 ms reply time, the task root read by a reader whose lead is `end - 50`. */
  function movedTo(end: number): { r: Rig; root: IndexLevelHold } {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 100, extensions: [] });
    const root = r.session.holdLevel(ROOT_LEVEL);
    r.move(root, 1_000, 0, 50);
    r.move(root, 1_030, 90, 140);
    r.move(root, 1_100, 100, end);
    return { r, root };
  }

  it.each([
    { lead: 100, count: 100 },
    { lead: 101, count: 200 },
  ])("is 200 rows only when the lead exceeds 100: $lead", ({ lead, count }) => {
    const { r } = movedTo(50 + lead);

    expect(
      lastRanges(r, ROOT_LEVEL).every((range) => range.count === count),
    ).toBe(true);
  });

  it("reads every other level on the longer grid too", () => {
    const { r } = movedTo(300);

    expect(lastRanges(r, DOCS)).toEqual([{ start: 0, count: 200 }]);
  });

  it("does not shrink again while the reader is at rest", () => {
    const { r, root } = movedTo(300);
    expect(
      lastRanges(r, ROOT_LEVEL).every((range) => range.count === 200),
    ).toBe(true);

    r.move(root, 3_000, 100, 130);
    r.move(root, 5_000, 100, 130);

    expect(lastRanges(r, ROOT_LEVEL)).toEqual([{ start: 0, count: 200 }]);
  });

  it("starts again at 100 rows with 40 beyond the window on a new subscription", () => {
    const { r } = movedTo(300);
    expect(lastRanges(r, DOCS)).toEqual([{ start: 0, count: 200 }]);

    r.lane.session.drop();
    r.lane.session.connect();
    r.settle();

    // The windows stand at 100..300 and 0..30: 40 rows beyond each edge.
    expect(lastRanges(r, ROOT_LEVEL)).toEqual([
      { start: 0, count: 100 },
      { start: 100, count: 100 },
      { start: 200, count: 100 },
      { start: 300, count: 100 },
    ]);
    expect(lastRanges(r, DOCS)).toEqual([{ start: 0, count: 100 }]);
  });
});

describe("a level no holder draws", () => {
  const TOTAL_ONLY = levelKey({ kind: "root" }, SORT_BY_NAME, {
    statuses: [],
    kinds: ["spec"],
  });

  function grown(): Rig {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 100, extensions: [] });
    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([200]);
    return r;
  }

  it("reads one starting page however far the page has grown", () => {
    const r = grown();

    r.session.holdLevel(TOTAL_ONLY);
    r.settle();

    expect(lastRanges(r, TOTAL_ONLY)).toEqual([{ start: 0, count: 100 }]);
  });

  it("is read on the grown grid once a holder draws a window in it", () => {
    const r = grown();
    const hold = r.session.holdLevel(TOTAL_ONLY);
    r.settle();

    r.move(hold, 2_000, 250, 300);

    expect(lastRanges(r, TOTAL_ONLY)).toEqual([{ start: 200, count: 200 }]);
  });
});

describe("the budgets under read-ahead", () => {
  const SORTS = ["name", "updated", "created"] as const;
  const KINDS = [
    "canvas",
    "file",
    "html",
    "review",
    "story",
    "ticket",
  ] as const;

  /** `count` distinct levels of the task root, each listing every spec. */
  function rootLevels(count: number): EpicIndexLevelKey[] {
    const keys: EpicIndexLevelKey[] = [];
    for (let subset = 0; subset < 2 ** KINDS.length; subset += 1) {
      const kinds: EpicIndexFilter["kinds"] = [
        "spec",
        ...KINDS.filter((_, index) => (subset >> index) % 2 === 1),
      ];
      kinds.sort();
      for (const field of SORTS) {
        for (const direction of ["asc", "desc"] as const) {
          keys.push(
            levelKey(
              { kind: "root" },
              { field, direction },
              {
                statuses: [],
                kinds,
              },
            ),
          );
        }
      }
    }
    return keys.slice(0, count);
  }

  it("reads at most four pages of a level, on the starting grid and the grown one", () => {
    const r = openRig(indexEntries());
    const root = r.session.holdLevel(ROOT_LEVEL);
    r.move(root, 0, 0, 1_000);
    expect(lastRanges(r, ROOT_LEVEL)).toHaveLength(
      EPIC_INDEX_MAX_RANGES_PER_LEVEL,
    );

    measureReplies(r, { first: 100, extensions: [] });
    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([200]);
    r.move(root, 2_000, 0, 1_000);

    const sent = r.lane.session
      .sentOfKind("watch")
      .flatMap((frame) => frame.levels);
    expect(sent.length).toBeGreaterThan(0);
    for (const level of sent) {
      expect(level.ranges.length).toBeLessThanOrEqual(
        EPIC_INDEX_MAX_RANGES_PER_LEVEL,
      );
    }
    expect(lastRanges(r, ROOT_LEVEL)).toHaveLength(
      EPIC_INDEX_MAX_RANGES_PER_LEVEL,
    );
  });

  it("covers at most 128 ranges over all levels once the page has grown", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 100, extensions: [] });
    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([200]);
    const keys = rootLevels(40);
    for (const key of keys) {
      r.move(r.session.holdLevel(key), 2_000, 0, 800);
    }
    r.lane.flush();
    r.settle();

    const covered = keys.filter(
      (key) =>
        indexLevelOf(r.session.store.getState(), canonicalIndexLevelKey(key))
          ?.coverage.state === "covered",
    );
    expect(covered).toHaveLength(
      EPIC_INDEX_MAX_RANGES / EPIC_INDEX_MAX_RANGES_PER_LEVEL,
    );
    for (const key of covered) {
      expect(lastRanges(r, key)).toHaveLength(EPIC_INDEX_MAX_RANGES_PER_LEVEL);
    }
  });
});

describe("the pages planned for a long jump", () => {
  it("are the nearest four to the window, though the reader moved 500,000 rows and the level has no total", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 100, extensions: [] });
    // A level nothing has read: its total is not known.
    const fresh = levelKey(
      { kind: "root" },
      { field: "updated", direction: "desc" },
      NO_FILTER,
    );
    const hold = r.session.holdLevel(fresh);
    r.move(hold, 1_000, 0, 50);

    r.move(hold, 1_030, 500_000, 500_050);

    // The lead is the whole jump, so the page is 200 rows; the pages nearest
    // the window's centre are the four kept.
    expect(lastRanges(r, fresh)).toEqual([
      { start: 500_000, count: 200 },
      { start: 500_200, count: 200 },
      { start: 500_400, count: 200 },
      { start: 500_600, count: 200 },
    ]);
  });
});

describe("the pages planned for a window past a level's end", () => {
  it("plan the page holding the rows the level has, when the window is far past a level that shrank", () => {
    const r = openRig(rootEntries(500));
    const hold = r.session.holdLevel(ROOT_LEVEL);
    r.move(hold, 0, 0, 50);
    r.answerAfter(0, 10);

    // Rows 400..499 are all there are of a window that asks for 2,000 more.
    r.move(hold, 1_000, 400, 2_400);

    expect(lastRanges(r, ROOT_LEVEL)).toEqual([{ start: 400, count: 200 }]);
  });
});

describe("a new subscription after the page grew", () => {
  it("declares the starting 100-row plan first, and sends one watch of the level before the first reply", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 100, extensions: [] });
    expect(rootPageRowsAfterMoving(r, 1_000)).toEqual([200]);
    expect(lastRanges(r, DOCS).every((range) => range.count === 200)).toBe(
      true,
    );
    const sent = watchCount(r);

    r.at(5_000);
    r.lane.session.drop();
    r.lane.session.connect();
    r.settle();

    const after = r.lane.session
      .sentOfKind("watch")
      .slice(sent)
      .flatMap((frame) => frame.levels)
      .filter((level) => JSON.stringify(level.key) === JSON.stringify(DOCS));
    expect(after).toHaveLength(1);
    expect(after[0].ranges.every((range) => range.count === 100)).toBe(true);
  });
});

describe("one reading of the clock per flush", () => {
  const SPEC_PLUS = ["canvas", "file", "html", "review"] as const;

  /** `count` distinct levels of the task root that each list every root spec. */
  function fullLevels(count: number): EpicIndexLevelKey[] {
    const keys: EpicIndexLevelKey[] = [];
    for (let subset = 0; subset < 2 ** SPEC_PLUS.length; subset += 1) {
      const kinds: EpicIndexFilter["kinds"] = [
        "spec",
        ...SPEC_PLUS.filter((_, index) => (subset >> index) % 2 === 1),
      ];
      kinds.sort();
      for (const direction of ["asc", "desc"] as const) {
        keys.push(
          levelKey(
            { kind: "root" },
            { field: "name", direction },
            {
              statuses: [],
              kinds,
            },
          ),
        );
      }
    }
    return keys.slice(0, count);
  }

  /**
   * The coverage of 33 levels held, 127 ranges on 32 of them, after a holder
   * of the 33rd moved to `[80,100)` `ageMs` after `[140,160)` and back, with a
   * clock that moves on at every read.
   */
  function coverageAfterMoving(ageMs: number): string[] {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 100, extensions: [] });
    // 31 levels cover four pages and one covers three: 127 of the 128 ranges.
    const others = fullLevels(32);
    others.forEach((key, index) => {
      r.move(r.session.holdLevel(key), 5_000, 0, index === 0 ? 300 : 400);
    });
    const moving = r.session.holdLevel(ROOT_LEVEL);
    r.move(moving, 5_000, 140, 160);
    r.move(moving, 5_000 + ageMs, 80, 100);
    r.tick(1);
    r.move(moving, 5_200, 140, 160);
    r.settle();
    return [...others, ROOT_LEVEL].map(
      (key) =>
        r.session.store.getState().levels[canonicalIndexLevelKey(key)].coverage
          .state,
    );
  }

  it("keeps every level covered when a holder's lead ages out between the reads of the clock", () => {
    // The oldest position stops being the base of the lead part way through
    // the flush. A holder planned from two reads of the clock plans differently
    // for admission and for the watch, and the watch can go over the budget the
    // admission left.
    const states = coverageAfterMoving(120);

    expect(states).toEqual(states.map(() => "covered"));
    expect(states).toHaveLength(33);
  });
});

describe("a restart on the starting grid", () => {
  it("declares no held revision for rows cut from a longer page, and reads them", () => {
    const r = openRig(indexEntries());
    const docs = measureReplies(r, { first: 100, extensions: [] });
    // The grid has grown: the second page read is 200 rows.
    r.move(docs, 1_000, 120, 150);
    r.answerAfter(1_000, 10);
    expect(lastRanges(r, DOCS)[0]).toEqual({ start: 0, count: 200 });
    // The restart is planned on the starting grid, from the window at 0.
    r.move(docs, 1_100, 0, 30);
    r.lane.session.drop();
    r.lane.session.connect();
    r.lane.flush();
    r.settle();
    expect(lastRanges(r, DOCS)).toEqual([{ start: 0, count: 100 }]);
    const watches = watchCount(r);
    const readsOf100 = (): number =>
      r.lane.session
        .deliveredOfKind("range")
        .filter((frame) => frame.start === 100).length;
    const before = readsOf100();

    r.move(docs, 1_200, 120, 150);

    const declared = r.lane.session.sentOfKind("watch").slice(watches);
    expect(
      declared.flatMap((frame) =>
        frame.levels.flatMap((level) =>
          level.ranges
            .filter((range) => range.start === 100)
            .map((range) => range.heldRevision),
        ),
      ),
    ).toEqual([null]);
    r.answerAfter(1_200, 10);
    expect(readsOf100()).toBe(before + 1);
    expect(
      r.lane.session
        .deliveredOfKind("rangeUnchanged")
        .filter((frame) => frame.start === 100),
    ).toEqual([]);
  });
});
