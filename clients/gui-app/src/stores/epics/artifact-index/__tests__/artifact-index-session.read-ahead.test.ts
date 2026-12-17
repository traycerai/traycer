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
  const clock = { ms: 0 };
  const session = createArtifactIndexSession({
    epicId: EPIC_ID,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    now: () => clock.ms,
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
 * A reader of the task root moves 170 rows over 100 ms, 120 of them in the
 * last 70 ms: its lead is 170 rows when the last reply took 100 ms or more, and
 * 80 when it took 70 ms or less. The range sizes the root is read in then say
 * which reply time the session holds.
 */
function rootPageRowsAfterMoving(r: Rig): readonly number[] {
  const root = r.session.holdLevel(ROOT_LEVEL);
  r.move(root, 1_000, 0, 50);
  r.move(root, 1_030, 90, 140);
  r.move(root, 1_100, 170, 220);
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

    expect(rootPageRowsAfterMoving(r)).toEqual([100]);
  });
});

describe("the reply time", () => {
  it("is seeded by the first reply to a range", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 100, extensions: [] });

    expect(rootPageRowsAfterMoving(r)).toEqual([200]);
  });

  it("is the reply to a page that extends a covered level, over the first reply", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 100, extensions: [50] });

    expect(rootPageRowsAfterMoving(r)).toEqual([100]);
  });

  it("is the longest reply to an extension", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 30, extensions: [40, 100, 60] });

    expect(rootPageRowsAfterMoving(r)).toEqual([200]);
  });

  it("is not moved by a slow reply to a range that does not extend a covered level", () => {
    const r = openRig(indexEntries());
    measureReplies(r, { first: 30, extensions: [40] });
    // The task root is read for the first time, slowly: not an extension.
    const root = r.session.holdLevel(ROOT_LEVEL);
    r.move(root, 800, 0, 30);
    r.answerAfter(800, 400);

    expect(rootPageRowsAfterMoving(r)).toEqual([100]);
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
    expect(rootPageRowsAfterMoving(r)).toEqual([100]);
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

    expect(rootPageRowsAfterMoving(r)).toEqual([100]);
  });

  it("is not timed when its page left the plan before the answer", () => {
    const r = openRig(indexEntries());
    const docs = measureReplies(r, { first: 30, extensions: [] });
    r.move(docs, 200, 60, 90);
    // The reader is back at the top before page 1 is answered.
    r.move(docs, 300, 0, 30);
    expect(lastRanges(r, DOCS)).toEqual([{ start: 0, count: 100 }]);
    r.answerAfter(300, 600);

    expect(rootPageRowsAfterMoving(r)).toEqual([100]);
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
    expect(rootPageRowsAfterMoving(r)).toEqual([200]);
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
    expect(rootPageRowsAfterMoving(r)).toEqual([200]);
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
    expect(rootPageRowsAfterMoving(r)).toEqual([200]);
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
