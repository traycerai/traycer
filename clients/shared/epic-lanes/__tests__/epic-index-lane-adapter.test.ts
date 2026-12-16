import { describe, expect, it } from "vitest";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PINS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  type EpicIndexBudget,
  type EpicIndexLevelKey,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  FakeEpicIndexLane,
  type FakeEpicIndexLaneSession,
} from "../__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  UNREAD_ROOT_LEVEL,
  entryOf,
  rootEntries,
  wireAdapter,
  type WiredIndexLane,
} from "../__testing__/epic-index-fixtures";
import type {
  EpicIndexLaneEvent,
  EpicIndexRange,
} from "../epic-index-lane-adapter";

interface Harness extends WiredIndexLane {
  readonly lane: FakeEpicIndexLane;
  /** What the consumer says it holds, by key and range. */
  readonly held: Map<string, string>;
  /** The consumer keeps every range it was handed. */
  keepRanges(): void;
}

function heldKey(key: EpicIndexLevelKey, range: EpicIndexRange): string {
  return `${JSON.stringify(key)}|${range.start}|${range.count}`;
}

function harness(options: {
  readonly autoConnect: boolean;
  readonly mode: "sync" | "queued";
}): Harness {
  const lane = new FakeEpicIndexLane(options);
  lane.upsert(rootEntries(3));
  const held = new Map<string, string>();
  const wired = wireAdapter(lane, {
    readMarks: () => null,
    heldRevision: (key, range) => held.get(heldKey(key, range)) ?? null,
  });
  return {
    ...wired,
    lane,
    held,
    keepRanges: () => {
      for (const event of wired.eventsOfKind("range")) {
        held.set(heldKey(event.key, event.range), event.revision);
      }
    },
  };
}

const FIRST_TEN: readonly EpicIndexRange[] = [{ start: 0, count: 10 }];

function ranges(
  events: readonly EpicIndexLaneEvent[],
): Extract<EpicIndexLaneEvent, { kind: "range" }>[] {
  return events.filter(
    (event): event is Extract<EpicIndexLaneEvent, { kind: "range" }> =>
      event.kind === "range",
  );
}

function session(h: Harness): FakeEpicIndexLaneSession {
  return h.lane.session;
}

function ids(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${index}`);
}

describe("epic index lane adapter", () => {
  describe("declaration", () => {
    it("sends a coverage request made before the lane opens once the first standing arrives", () => {
      const h = harness({ autoConnect: false, mode: "sync" });
      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      expect(session(h).sentFrames).toEqual([]);

      session(h).connect();

      const watches = session(h).sentOfKind("watch");
      expect(watches).toHaveLength(1);
      expect(watches[0].generation).toBe(1);
      expect(ranges(h.events)).toHaveLength(1);
    });

    it("names no read-filtered level when the first standing withholds read state", () => {
      const h = harness({ autoConnect: false, mode: "sync" });
      h.lane.setWithheld("cutNotPublished");
      h.adapter.watch([
        { levelId: "plain", key: ROOT_LEVEL, ranges: FIRST_TEN },
        { levelId: "unread", key: UNREAD_ROOT_LEVEL, ranges: FIRST_TEN },
      ]);

      session(h).connect();

      const watches = session(h).sentOfKind("watch");
      expect(
        watches.flatMap((frame) => frame.levels.map((l) => l.levelId)),
      ).toEqual(["plain"]);
      expect(session(h).deliveredOfKind("refused")).toEqual([]);
      expect(h.eventsOfKind("level-uncovered")).toEqual([
        expect.objectContaining({
          levelId: "unread",
          reason: { reason: "readStateUnavailable" },
        }),
      ]);
    });

    it("puts a read-filtered level in a watch frame of its own", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch([
        { levelId: "plain", key: ROOT_LEVEL, ranges: FIRST_TEN },
        { levelId: "unread", key: UNREAD_ROOT_LEVEL, ranges: FIRST_TEN },
      ]);

      const frames = session(h)
        .sentOfKind("watch")
        .map((frame) => frame.levels.map((level) => level.levelId));
      expect(frames).toEqual([["plain"], ["unread"]]);
    });

    it("declares levels with held revisions, pins and unanswered locates again on a reconnect, under new generations", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      h.adapter.pin([{ artifactId: "a00001", grade: "content" }]);
      h.keepRanges();
      h.lane.mode = "queued";
      h.adapter.locate({
        requestId: "r1",
        artifactId: "a00002",
        sort: ROOT_LEVEL.sort,
        filter: ROOT_LEVEL.filter,
      });
      const generationsBefore = [
        ...session(h).sentOfKind("watch"),
        ...session(h).sentOfKind("pin"),
      ].map((frame) => frame.generation);
      const revision = ranges(h.events)[0].revision;

      session(h).drop();
      h.lane.mode = "sync";
      session(h).connect();

      const watches = session(h).sentOfKind("watch");
      const redeclared = watches[watches.length - 1];
      expect(redeclared.levels).toEqual([
        {
          levelId: "L1",
          key: ROOT_LEVEL,
          ranges: [{ start: 0, count: 10, heldRevision: revision }],
        },
      ]);
      const pins = session(h).sentOfKind("pin");
      expect(pins[pins.length - 1].pins).toEqual([
        { artifactId: "a00001", grade: "content" },
      ]);
      expect(session(h).sentOfKind("locate")).toHaveLength(2);
      expect(h.eventsOfKind("located")).toEqual([
        expect.objectContaining({
          requestId: "r1",
          answer: expect.objectContaining({ result: "found" }),
        }),
      ]);
      const generationsAfter = [
        redeclared.generation,
        pins[pins.length - 1].generation,
      ];
      expect(Math.min(...generationsAfter)).toBeGreaterThan(
        Math.max(...generationsBefore),
      );
    });

    it("answers a range declared again with the revision it holds as unchanged", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      h.keepRanges();
      const revision = ranges(h.events)[0].revision;

      session(h).drop();
      session(h).connect();

      expect(h.eventsOfKind("range-unchanged")).toEqual([
        expect.objectContaining({
          levelId: "L1",
          revision,
          range: { start: 0, count: 10 },
        }),
      ]);
      expect(ranges(h.events)).toHaveLength(1);
    });

    it("sends no re-declaration over a held outage and lets queued frames flow on resume", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch([{ levelId: "A", key: ROOT_LEVEL, ranges: FIRST_TEN }]);

      session(h).hold();
      h.adapter.watch([
        { levelId: "B", key: UNREAD_ROOT_LEVEL, ranges: FIRST_TEN },
      ]);
      expect(ranges(h.events).map((event) => event.levelId)).toEqual(["A"]);
      session(h).resume();

      const watches = session(h).sentOfKind("watch");
      expect(
        watches.map((frame) => frame.levels.map((level) => level.levelId)),
      ).toEqual([["A"], ["B"]]);
      expect(session(h).deliveredOfKind("standing")).toHaveLength(1);
      expect(ranges(h.events).map((event) => event.levelId)).toEqual([
        "A",
        "B",
      ]);
    });
  });

  describe("stale answers", () => {
    it("drops the answer to a level that was watched again before it arrived", () => {
      const h = harness({ autoConnect: true, mode: "queued" });
      h.adapter.watch([
        { levelId: "L1", key: ROOT_LEVEL, ranges: [{ start: 0, count: 2 }] },
      ]);
      h.adapter.watch([
        { levelId: "L1", key: ROOT_LEVEL, ranges: [{ start: 2, count: 1 }] },
      ]);

      h.lane.flush();

      expect(session(h).deliveredOfKind("range")).toHaveLength(2);
      expect(ranges(h.events)).toEqual([
        expect.objectContaining({
          levelId: "L1",
          range: { start: 2, count: 1 },
        }),
      ]);
    });

    it("drops the answer to a pin that was pinned again before it arrived", () => {
      const h = harness({ autoConnect: true, mode: "queued" });
      h.adapter.pin([{ artifactId: "a00000", grade: "row" }]);
      h.adapter.pin([{ artifactId: "a00000", grade: "row" }]);

      h.lane.flush();

      expect(session(h).deliveredOfKind("pins")).toHaveLength(2);
      expect(h.eventsOfKind("pin-answer")).toHaveLength(1);
    });

    it("drops the answer to a level that is no longer covered", () => {
      const h = harness({ autoConnect: true, mode: "queued" });
      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      h.adapter.unwatch(["L1"]);

      h.lane.flush();

      expect(session(h).deliveredOfKind("range")).toHaveLength(1);
      expect(ranges(h.events)).toEqual([]);
    });

    it("drops the answer to a pin that is no longer pinned", () => {
      const h = harness({ autoConnect: true, mode: "queued" });
      h.adapter.pin([{ artifactId: "a00000", grade: "row" }]);
      h.adapter.unpin(["a00000"]);

      h.lane.flush();

      expect(session(h).deliveredOfKind("pins")).toHaveLength(1);
      expect(h.eventsOfKind("pin-answer")).toEqual([]);
    });

    it("drops a frame from another authority epoch than the latest standing's", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      h.lane.changeAuthorityEpoch("epoch-2");
      const before = h.events.length;

      session(h).deliver({
        kind: "range",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-1",
        generation: 1,
        levelId: "L1",
        revision: "from-the-old-epoch",
        total: 0,
        start: 0,
        rows: [],
      });

      expect(h.events.length).toBe(before);
    });

    it("keeps no row past the range it declared", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch([
        { levelId: "L1", key: ROOT_LEVEL, ranges: [{ start: 0, count: 2 }] },
      ]);
      const before = ranges(h.events).length;

      session(h).deliver({
        kind: "range",
        hasBinaryPayload: false,
        authorityEpoch: h.lane.authorityEpoch,
        generation: session(h).connection?.latestGeneration ?? 1,
        levelId: "L1",
        revision: "three-rows",
        total: 3,
        start: 0,
        rows: ids("x", 3).map((id) => ({
          row: "artifact" as const,
          artifact: entryOf(id, {}).artifact,
          childCount: 0,
          unread: "none" as const,
          activity: null,
        })),
      });

      const answered = ranges(h.events).slice(before);
      expect(answered.map((event) => event.rows.length)).toEqual([2]);
    });
  });

  describe("refusals", () => {
    it("uncovers only the handles a refused frame named whose generation is still the refused one", () => {
      const h = harness({ autoConnect: true, mode: "queued" });
      h.adapter.watch(
        ids("L", EPIC_INDEX_MAX_LEVELS).map((levelId) => ({
          levelId,
          key: ROOT_LEVEL,
          ranges: [{ start: 0, count: 1 }],
        })),
      );
      h.lane.flush();
      // The server misses an unwatch the client sent, so its coverage is wider.
      h.adapter.unwatch(["L0", "L1"]);
      session(h).queued.splice(0);
      h.adapter.watch(
        ["X", "Y"].map((levelId) => ({
          levelId,
          key: ROOT_LEVEL,
          ranges: [{ start: 0, count: 1 }],
        })),
      );
      h.adapter.watch([{ levelId: "Y", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      const [refusedFrame] = session(h).queued.splice(0, 1);

      h.lane.answer(session(h), refusedFrame);

      expect(h.eventsOfKind("level-uncovered")).toEqual([
        expect.objectContaining({
          levelId: "X",
          reason: { reason: "budget", budget: "levels" },
        }),
      ]);
      expect(h.adapter.isLevelCovered("X")).toBe(false);
      expect(h.adapter.isLevelCovered("Y")).toBe(true);
    });

    it("uncovers only the pins a refused pin frame named", () => {
      const h = harness({ autoConnect: true, mode: "queued" });
      h.adapter.pin(
        ids("p", EPIC_INDEX_MAX_PINS).map((artifactId) => ({
          artifactId,
          grade: "row" as const,
        })),
      );
      h.lane.flush();
      h.adapter.unpin(["p0", "p1"]);
      session(h).queued.splice(0);
      h.adapter.pin([
        { artifactId: "x", grade: "row" },
        { artifactId: "y", grade: "row" },
      ]);

      h.lane.flush();

      expect(
        h.eventsOfKind("pin-uncovered").map((event) => event.artifactId),
      ).toEqual(["x", "y"]);
      expect(h.eventsOfKind("pin-uncovered")[0].reason).toEqual({
        reason: "budget",
        budget: "pins",
      });
      expect(h.adapter.isPinned("p5")).toBe(true);
    });

    it("starts a fresh subscription when the server says a generation did not increase", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      const served = session(h).connection;
      if (served === null) throw new Error("The lane is not open.");
      served.latestGeneration = 100;

      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);

      expect(session(h).deliveredOfKind("refused")).toEqual([
        expect.objectContaining({
          reason: { reason: "generationNotIncreasing" },
        }),
      ]);
      expect(session(h).deliveredOfKind("standing")).toHaveLength(2);
      const watches = session(h).sentOfKind("watch");
      expect(watches).toHaveLength(2);
      expect(watches[1].generation).toBeGreaterThan(watches[0].generation);
      expect(h.adapter.isLevelCovered("L1")).toBe(true);
      expect(ranges(h.events)).toHaveLength(1);
    });

    it("returns read-filtered levels as uncovered when read state becomes withheld, and keeps the rest", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch([
        { levelId: "plain", key: ROOT_LEVEL, ranges: FIRST_TEN },
        { levelId: "unread", key: UNREAD_ROOT_LEVEL, ranges: FIRST_TEN },
      ]);

      h.lane.setWithheld("historyNotEstablished");

      expect(h.eventsOfKind("level-uncovered")).toEqual([
        expect.objectContaining({
          levelId: "unread",
          reason: { reason: "readStateUnavailable" },
        }),
      ]);
      expect(h.adapter.isLevelCovered("plain")).toBe(true);
      expect(h.adapter.isLevelCovered("unread")).toBe(false);
    });

    it("refuses a watch of a read-filtered level locally while read state is withheld", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.setWithheld("cutNotPublished");
      const sent = session(h).sentFrames.length;

      const result = h.adapter.watch([
        { levelId: "unread", key: UNREAD_ROOT_LEVEL, ranges: FIRST_TEN },
      ]);

      expect(result).toEqual({
        kind: "refused",
        reason: "readStateUnavailable",
      });
      expect(session(h).sentFrames).toHaveLength(sent);
      expect(h.adapter.isLevelCovered("unread")).toBe(false);
    });
  });

  describe("budgets", () => {
    const fourRanges: readonly EpicIndexRange[] = [0, 10, 20, 30].map(
      (start) => ({ start, count: 10 }),
    );
    const cases: ReadonlyArray<
      [
        EpicIndexBudget,
        () => ReadonlyArray<{
          readonly levelId: string;
          readonly key: EpicIndexLevelKey;
          readonly ranges: readonly EpicIndexRange[];
        }>,
      ]
    > = [
      [
        "levels",
        () =>
          ids("L", EPIC_INDEX_MAX_LEVELS + 1).map((levelId) => ({
            levelId,
            key: ROOT_LEVEL,
            ranges: FIRST_TEN,
          })),
      ],
      [
        "ranges",
        () =>
          ids(
            "L",
            EPIC_INDEX_MAX_RANGES / EPIC_INDEX_MAX_RANGES_PER_LEVEL + 1,
          ).map((levelId) => ({
            levelId,
            key: ROOT_LEVEL,
            ranges: fourRanges,
          })),
      ],
      [
        "rangesPerLevel",
        () => [
          {
            levelId: "L1",
            key: ROOT_LEVEL,
            ranges: [...fourRanges, { start: 40, count: 10 }],
          },
        ],
      ],
      [
        "rowsPerRange",
        () => [
          {
            levelId: "L1",
            key: ROOT_LEVEL,
            ranges: [{ start: 0, count: EPIC_INDEX_MAX_ROWS_PER_RANGE + 1 }],
          },
        ],
      ],
    ];

    it.each(cases)(
      "refuses a watch over the %s budget whole, with nothing sent",
      (budget, build) => {
        const h = harness({ autoConnect: true, mode: "sync" });
        const requested = build();

        const result = h.adapter.watch(requested);

        expect(result).toEqual({ kind: "refused", reason: "budget", budget });
        expect(session(h).sentOfKind("watch")).toEqual([]);
        expect(h.adapter.isLevelCovered(requested[0].levelId)).toBe(false);
      },
    );

    it("refuses a pin request over the pins budget whole, with nothing sent", () => {
      const h = harness({ autoConnect: true, mode: "sync" });

      const result = h.adapter.pin(
        ids("p", EPIC_INDEX_MAX_PINS + 1).map((artifactId) => ({
          artifactId,
          grade: "row" as const,
        })),
      );

      expect(result).toEqual({
        kind: "refused",
        reason: "budget",
        budget: "pins",
      });
      expect(session(h).sentOfKind("pin")).toEqual([]);
      expect(h.adapter.isPinned("p0")).toBe(false);
    });

    it("counts levels already covered against the budget", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch(
        ids("L", EPIC_INDEX_MAX_LEVELS).map((levelId) => ({
          levelId,
          key: ROOT_LEVEL,
          ranges: [{ start: 0, count: 1 }],
        })),
      );

      const replacing = h.adapter.watch([
        { levelId: "L0", key: ROOT_LEVEL, ranges: FIRST_TEN },
      ]);
      const adding = h.adapter.watch([
        { levelId: "extra", key: ROOT_LEVEL, ranges: FIRST_TEN },
      ]);

      expect(replacing).toEqual({ kind: "accepted" });
      expect(adding).toEqual({
        kind: "refused",
        reason: "budget",
        budget: "levels",
      });
    });
  });

  describe("read marks", () => {
    it("sends a mark and a mark-all under a standing that names a history", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([entryOf("m1", { activity: "5" })]);

      expect(h.adapter.markRead("m1", "5")).toBe("sent");
      expect(h.adapter.markAllRead()).toBe("sent");

      expect(session(h).sentOfKind("markRead")).toEqual([
        expect.objectContaining({
          history: "history-1",
          artifactId: "m1",
          activity: "5",
        }),
      ]);
      expect(session(h).sentOfKind("markAllRead")).toHaveLength(1);
    });

    it("defers a mark before the first standing", () => {
      const h = harness({ autoConnect: false, mode: "sync" });

      expect(h.adapter.markRead("m1", "5")).toBe("deferred");
      expect(h.adapter.markAllRead()).toBe("deferred");
      expect(session(h).sentFrames).toEqual([]);
    });

    it("defers a mark between connections", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      session(h).drop();

      expect(h.adapter.markRead("m1", "5")).toBe("deferred");
      expect(h.adapter.markAllRead()).toBe("deferred");
      expect(session(h).sentOfKind("markRead")).toEqual([]);
    });

    it("withholds a mark while read state is withheld", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.setWithheld("historyNotEstablished");

      expect(h.adapter.markRead("m1", "5")).toBe("withheld");
      expect(h.adapter.markAllRead()).toBe("withheld");
      expect(session(h).sentOfKind("markRead")).toEqual([]);
      expect(session(h).sentOfKind("markAllRead")).toEqual([]);
    });
  });
});
