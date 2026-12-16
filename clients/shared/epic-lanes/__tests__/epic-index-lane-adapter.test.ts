import { describe, expect, it } from "vitest";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PINS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  EPIC_INDEX_PIN_FRAME_TARGET_BYTES,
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
  indexStreamClientFactory,
  markerOf,
  rootEntries,
  wireAdapter,
  type WiredIndexLane,
} from "../__testing__/epic-index-fixtures";
import {
  createEpicIndexLaneAdapter,
  type EpicIndexCoverageResult,
  type EpicIndexLaneAdapter,
  type EpicIndexLaneEvent,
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

  describe("subscription lifecycle", () => {
    it("tells its consumer when coverage is declared and when the subscription ends", () => {
      const h = harness({ autoConnect: false, mode: "sync" });
      expect(h.adapter.isDeclared()).toBe(false);

      session(h).connect();
      expect(h.adapter.isDeclared()).toBe(true);
      session(h).drop();
      expect(h.adapter.isDeclared()).toBe(false);
      session(h).connect();

      expect(
        h.events
          .map((event) => event.kind)
          .filter(
            (kind) => kind === "declared" || kind === "subscription-ended",
          ),
      ).toEqual(["declared", "subscription-ended", "declared"]);
    });

    it("does not let a subscription replaced from inside its own first standing declare before the replacement's standing", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: false, mode: "sync" });
      const events: EpicIndexLaneEvent[] = [];
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        readMarks: () => null,
        heldRevision: () => null,
      });
      let replaced = false;
      adapter.attach({
        emit: (event) => {
          events.push(event);
          if (event.kind === "standing" && !replaced) {
            replaced = true;
            adapter.resubscribe();
          }
        },
      });
      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      adapter.pin([{ artifactId: "a00000", grade: "row" }]);
      lane.upsert(rootEntries(3));
      const retired = lane.sessions[0];

      retired.connect();

      expect(lane.sessions).toHaveLength(2);
      const replacement = lane.sessions[1];
      expect(retired.sentFrames).toEqual([]);
      expect(replacement.sentFrames).toEqual([]);
      expect(
        events.some(
          (event) =>
            event.kind === "status" && event.status.connection === "connecting",
        ),
      ).toBe(true);

      replacement.connect();

      expect(replacement.sentOfKind("watch")).toHaveLength(1);
      expect(replacement.sentOfKind("pin")).toHaveLength(1);
      expect(events.filter((event) => event.kind === "range")).toHaveLength(1);
      expect(
        events.filter((event) => event.kind === "pin-answer"),
      ).toHaveLength(1);
    });

    it("keeps the replacement as the client when its predecessor's first standing arrives inside the factory and the consumer resubscribes from it", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert(rootEntries(3));
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        readMarks: () => null,
        heldRevision: () => null,
      });
      let replaced = false;
      adapter.attach({
        emit: (event) => {
          if (event.kind === "standing" && !replaced) {
            replaced = true;
            adapter.resubscribe();
          }
        },
      });

      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);

      expect(lane.sessions).toHaveLength(2);
      expect(lane.sessions[0].sentFrames).toEqual([]);
      expect(lane.sessions[0].closed).toBe(true);
      expect(lane.sessions[1].sentOfKind("watch")).toHaveLength(1);
      adapter.detach();
      expect(lane.sessions[1].closed).toBe(true);
    });

    it("changes no coverage when a standing is sent again within a subscription", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      h.adapter.pin([{ artifactId: "a00000", grade: "row" }]);

      h.lane.setIndexConfirmed(false);
      h.lane.setIndexConfirmed(true);

      expect(
        h.eventsOfKind("standing").map((event) => event.indexConfirmed),
      ).toEqual([true, false, true]);
      expect(h.eventsOfKind("declared")).toHaveLength(1);
      expect(session(h).sentOfKind("watch")).toHaveLength(1);
      expect(session(h).sentOfKind("pin")).toHaveLength(1);
    });

    it("does not end the subscription over a held outage", () => {
      const h = harness({ autoConnect: true, mode: "sync" });

      session(h).hold();
      session(h).resume();

      expect(h.eventsOfKind("subscription-ended")).toEqual([]);
      expect(h.adapter.isDeclared()).toBe(true);
    });
  });

  describe("stale answers", () => {
    it("drops the answer to a level that was watched again before it arrived", () => {
      const h = harness({ autoConnect: true, mode: "queued" });
      h.adapter.watch([
        { levelId: "L1", key: ROOT_LEVEL, ranges: [{ start: 0, count: 2 }] },
      ]);
      h.adapter.watch([
        { levelId: "L1", key: ROOT_LEVEL, ranges: [{ start: 0, count: 3 }] },
      ]);

      h.lane.flush();

      expect(session(h).deliveredOfKind("range")).toHaveLength(2);
      expect(ranges(h.events)).toEqual([
        expect.objectContaining({
          levelId: "L1",
          range: { start: 0, count: 3 },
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

    it("replaces the subscription when the server says a generation did not increase, and declares coverage on the new one", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      const retired = session(h);
      const served = retired.connection;
      if (served === null) throw new Error("The lane is not open.");
      served.latestGeneration = 100;

      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);

      expect(retired.deliveredOfKind("refused")).toEqual([
        expect.objectContaining({
          reason: { reason: "generationNotIncreasing" },
        }),
      ]);
      expect(retired.closed).toBe(true);
      expect(h.lane.sessions).toHaveLength(2);
      const fresh = session(h);
      expect(fresh).not.toBe(retired);
      const watches = fresh.sentOfKind("watch");
      expect(watches).toHaveLength(1);
      expect(watches[0].generation).toBeGreaterThan(
        retired.sentOfKind("watch")[0].generation,
      );
      expect(h.adapter.isLevelCovered("L1")).toBe(true);
      expect(ranges(h.events)).toHaveLength(1);
    });

    it("uncovers the handles of a refused frame even after a newer frame's answer arrived first", () => {
      const h = harness({ autoConnect: true, mode: "queued" });
      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      h.adapter.pin([{ artifactId: "a00000", grade: "row" }]);
      const epoch = h.lane.authorityEpoch;

      session(h).deliver({
        kind: "pins",
        hasBinaryPayload: false,
        authorityEpoch: epoch,
        generation: 2,
        answers: [
          {
            artifactId: "a00000",
            grade: "row",
            answer: { state: "unknownId" },
          },
        ],
      });
      session(h).deliver({
        kind: "refused",
        hasBinaryPayload: false,
        authorityEpoch: epoch,
        refusal: { target: "coverage", frame: "watch", generation: 1 },
        reason: { reason: "budget", budget: "levels" },
      });

      expect(h.eventsOfKind("pin-answer")).toHaveLength(1);
      expect(h.eventsOfKind("level-uncovered")).toEqual([
        expect.objectContaining({ levelId: "L1" }),
      ]);
      expect(h.adapter.isLevelCovered("L1")).toBe(false);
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

  describe("a batch at the range budget", () => {
    it("sends the frame that fits first when a plain level grows and a read-filtered one shrinks", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      const four: readonly EpicIndexRange[] = [0, 10, 20, 30].map((start) => ({
        start,
        count: 10,
      }));
      const fillers = ids("F", 30).map((levelId) => ({
        levelId,
        key: ROOT_LEVEL,
        ranges: four,
      }));
      const lone = { levelId: "F30", key: ROOT_LEVEL, ranges: FIRST_TEN };
      const plain = { levelId: "P", key: ROOT_LEVEL, ranges: four.slice(0, 3) };
      const unread = { levelId: "U", key: UNREAD_ROOT_LEVEL, ranges: four };
      expect(h.adapter.watch([...fillers, lone, plain, unread])).toEqual({
        kind: "accepted",
      });
      const sent = session(h).sentOfKind("watch").length;

      h.adapter.watch([
        { ...plain, ranges: four },
        { ...unread, ranges: four.slice(0, 3) },
      ]);

      expect(
        session(h)
          .sentOfKind("watch")
          .slice(sent)
          .map((frame) => frame.levels.map((level) => level.levelId)),
      ).toEqual([["U"], ["P"]]);
      expect(session(h).deliveredOfKind("refused")).toEqual([]);
      expect(h.adapter.isLevelCovered("P")).toBe(true);
      expect(h.adapter.isLevelCovered("U")).toBe(true);
    });
  });

  describe("the lane's cut and marks", () => {
    it("withholds read state until a published cut covers every activity", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([entryOf("m1", { activity: "9" })]);
      h.lane.publishCut("3");
      h.adapter.pin([{ artifactId: "m1", grade: "row" }]);

      h.lane.setWithheld("historyNotEstablished");
      h.lane.setWithheld(null);
      expect(h.adapter.readStanding()).toEqual({
        state: "withheld",
        reason: "cutNotPublished",
      });
      h.lane.publishCut("9");

      expect(h.adapter.readStanding()).toEqual({
        state: "issued",
        history: "history-1",
        watermark: "9",
      });
    });

    it("holds a mark-all until a published cut covers every activity, then states the watermark and answers it issued", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([entryOf("m1", { activity: "9" })]);
      h.lane.publishCut("9");
      h.lane.upsert([entryOf("m2", { activity: "12" })]);
      h.adapter.pin([{ artifactId: "m2", grade: "row" }]);

      expect(h.adapter.markAllRead("r1")).toBe("sent");
      expect(h.eventsOfKind("mark-all-answered")).toEqual([]);
      const before = h.events.length;
      h.lane.publishCut("12");

      expect(h.adapter.readStanding()).toEqual({
        state: "issued",
        history: "history-1",
        watermark: "12",
      });
      expect(
        h.events
          .slice(before)
          .filter(
            (event) =>
              event.kind === "standing" || event.kind === "mark-all-answered",
          )
          .map((event) =>
            event.kind === "standing"
              ? "standing"
              : `${event.requestId}:${event.outcome}`,
          ),
      ).toEqual(["standing", "r1:issued"]);
    });

    it("gives a covered level a new revision when the connection's marks change, even for a mark outside it", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      h.keepRanges();
      const oldRevision = ranges(h.events)[0].revision;

      expect(h.adapter.markRead("ghost", "50")).toBe("sent");

      const changed = h.eventsOfKind("level-changed");
      expect(changed).toHaveLength(1);
      expect(changed[0].revision).not.toBe(oldRevision);
      h.adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      expect(h.eventsOfKind("range-unchanged")).toEqual([]);
      expect(ranges(h.events)).toHaveLength(2);
    });

    it("issues no cut below an activity the lane served, even once that row is deleted", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([entryOf("m1", { activity: "9" })]);
      h.lane.publishCut("5");
      h.adapter.pin([{ artifactId: "m1", grade: "row" }]);
      expect(h.adapter.markAllRead("r1")).toBe("sent");

      h.lane.remove([markerOf("m1")]);
      h.lane.publishCut("6");
      expect(h.eventsOfKind("mark-all-answered")).toEqual([]);
      expect(h.adapter.readStanding()).toEqual({
        state: "issued",
        history: "history-1",
        watermark: "0",
      });
      h.lane.publishCut("9");

      expect(h.adapter.readStanding()).toEqual({
        state: "issued",
        history: "history-1",
        watermark: "9",
      });
      expect(
        h.eventsOfKind("mark-all-answered").map((event) => event.outcome),
      ).toEqual(["issued"]);
    });

    it("issues a fresh subscription the published cut of a new history, whatever the old history served", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([entryOf("big", { activity: "9000" })]);
      h.adapter.pin([{ artifactId: "big", grade: "row" }]);
      h.lane.history = "history-2";
      h.lane.upsert([entryOf("big", { activity: "10" })]);
      h.lane.publishCut("10");

      session(h).drop();
      session(h).connect();

      expect(h.adapter.readStanding()).toEqual({
        state: "issued",
        history: "history-2",
        watermark: "10",
      });
    });

    it("withholds read state in a new history until a cut is published in it", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([entryOf("big", { activity: "9500" })]);
      h.lane.publishCut("9000");
      h.adapter.pin([{ artifactId: "big", grade: "row" }]);
      h.lane.history = "history-2";
      h.lane.upsert([entryOf("big", { activity: "10" })]);

      session(h).drop();
      session(h).connect();

      expect(h.adapter.readStanding()).toEqual({
        state: "withheld",
        reason: "cutNotPublished",
      });
      h.lane.publishCut("10");

      expect(h.adapter.readStanding()).toEqual({
        state: "issued",
        history: "history-2",
        watermark: "10",
      });
    });

    it("lets a row that was inserted but never served leave a published cut below it standing", () => {
      const h = harness({ autoConnect: false, mode: "sync" });
      h.lane.upsert([entryOf("late", { activity: "50" })]);
      h.lane.publishCut("5");

      session(h).connect();

      expect(h.adapter.readStanding()).toEqual({
        state: "issued",
        history: "history-1",
        watermark: "5",
      });
    });

    it("splits two pin answers whose sizes sum to exactly the target into two frames", () => {
      const sizeOf = (answer: object): number =>
        new TextEncoder().encode(JSON.stringify(answer)).byteLength;
      const probe = harness({ autoConnect: true, mode: "sync" });
      probe.lane.upsert([entryOf("big1", { title: "" })]);
      probe.adapter.pin([{ artifactId: "big1", grade: "row" }]);
      const base = sizeOf(
        probe.lane.session.deliveredOfKind("pins")[0].answers[0],
      );
      const titleOfBytes = (bytes: number): string =>
        "\u754c".repeat(Math.floor(bytes / 3)) + "x".repeat(bytes % 3);
      const room = EPIC_INDEX_PIN_FRAME_TARGET_BYTES - 2 * base;
      const first = Math.floor(room / 2);

      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([
        entryOf("big1", { title: titleOfBytes(first) }),
        entryOf("big2", { title: titleOfBytes(room - first) }),
      ]);
      h.adapter.pin([
        { artifactId: "big1", grade: "row" },
        { artifactId: "big2", grade: "row" },
      ]);

      expect(
        session(h)
          .deliveredOfKind("pins")
          .map((frame) => frame.answers.length),
      ).toEqual([1, 1]);
    });

    it("keeps every pin frame holding several answers within the target, whole frame in UTF-8 bytes", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      const ids300 = ids("p", 300);
      h.lane.upsert(
        ids300.map((id) => entryOf(id, { title: "x".repeat(2_000) })),
      );

      h.adapter.pin(
        ids300.map((artifactId) => ({ artifactId, grade: "row" as const })),
      );

      const frames = session(h).deliveredOfKind("pins");
      expect(frames.length).toBeGreaterThan(1);
      for (const frame of frames) {
        if (frame.answers.length === 1) continue;
        expect(
          new TextEncoder().encode(JSON.stringify(frame)).byteLength,
        ).toBeLessThanOrEqual(EPIC_INDEX_PIN_FRAME_TARGET_BYTES);
      }
    });

    it("splits pin answers across frames by their size in UTF-8 bytes", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      const title = "\u754c".repeat(60_000);
      h.lane.upsert([entryOf("big1", { title }), entryOf("big2", { title })]);

      h.adapter.pin([
        { artifactId: "big1", grade: "row" },
        { artifactId: "big2", grade: "row" },
      ]);

      expect(
        session(h)
          .deliveredOfKind("pins")
          .map((frame) => frame.answers.length),
      ).toEqual([1, 1]);
    });
  });

  describe("a mark-all's answer", () => {
    it("answers a mark-all that moves nothing by its id alone, with no standing before it", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      const standings = h.eventsOfKind("standing").length;

      expect(h.adapter.markAllRead("r1")).toBe("sent");

      expect(h.eventsOfKind("standing")).toHaveLength(standings);
      expect(
        h
          .eventsOfKind("mark-all-answered")
          .map((event) => [event.requestId, event.outcome]),
      ).toEqual([["r1", "issued"]]);
    });

    it("answers every held mark-all, each by its own id, once a cut covers them", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([entryOf("m1", { activity: "9" })]);
      h.lane.publishCut("5");
      h.adapter.pin([{ artifactId: "m1", grade: "row" }]);

      h.adapter.markAllRead("r1");
      h.adapter.markAllRead("r2");
      expect(h.eventsOfKind("mark-all-answered")).toEqual([]);
      h.lane.publishCut("9");

      expect(
        h
          .eventsOfKind("mark-all-answered")
          .map((event) => [event.requestId, event.outcome]),
      ).toEqual([
        ["r1", "issued"],
        ["r2", "issued"],
      ]);
    });

    it("answers a held mark-all withheld when read state becomes withheld before a cut", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([entryOf("m1", { activity: "9" })]);
      h.lane.publishCut("5");
      h.adapter.pin([{ artifactId: "m1", grade: "row" }]);
      h.adapter.markAllRead("r1");

      h.lane.setWithheld("historyNotEstablished");
      h.lane.setWithheld(null);
      h.lane.publishCut("9");

      expect(
        h
          .eventsOfKind("mark-all-answered")
          .map((event) => [event.requestId, event.outcome]),
      ).toEqual([["r1", "withheld"]]);
    });

    /** A lane with a row at 9 served under a published cut of 5: a mark-all waits. */
    function heldRig(): Harness {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([entryOf("m1", { activity: "9" })]);
      h.lane.publishCut("5");
      h.adapter.pin([{ artifactId: "m1", grade: "row" }]);
      return h;
    }

    function answers(h: Harness): string[][] {
      return h
        .eventsOfKind("mark-all-answered")
        .map((event) => [event.requestId, event.outcome]);
    }

    it("answers a mark-all held under one history historyMismatch, never issued, once the lane has moved to another history and epoch", () => {
      const h = heldRig();
      h.adapter.markAllRead("r1");

      h.lane.history = "history-2";
      h.lane.changeAuthorityEpoch("epoch-2");
      h.lane.publishCut("9");

      expect(answers(h)).toEqual([["r1", "historyMismatch"]]);
    });

    it("answers a mark-all historyMismatch at once when the lane's history has moved but the connection's marks have not", () => {
      const h = heldRig();
      h.lane.history = "history-2";

      h.adapter.markAllRead("r1");

      expect(answers(h)).toEqual([["r1", "historyMismatch"]]);
    });

    it("answers a held mark-all exactly once, in the new epoch, across an authority epoch change in the same history", () => {
      const h = heldRig();
      h.adapter.markAllRead("r1");

      h.lane.changeAuthorityEpoch("epoch-2");
      h.lane.publishCut("9");

      const answered = session(h).deliveredOfKind("markAllAnswered");
      expect(answered).toHaveLength(1);
      expect(answered[0]).toMatchObject({
        requestId: "r1",
        outcome: "issued",
        authorityEpoch: "epoch-2",
      });
    });

    it("sends a subscription replaced from the callback for the mark-all's advancing standing no answer for the old id", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const events: EpicIndexLaneEvent[] = [];
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        readMarks: () => null,
        heldRevision: () => null,
      });
      let armed = false;
      adapter.attach({
        emit: (event) => {
          events.push(event);
          if (armed && event.kind === "standing") {
            armed = false;
            lane.session.drop();
            lane.session.connect();
          }
        },
      });
      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      lane.upsert([entryOf("m1", { activity: "9" })]);
      armed = true;

      expect(adapter.markAllRead("r1")).toBe("sent");

      // The first subscription's, the advancing one's and the reconnect's.
      expect(events.filter((event) => event.kind === "standing")).toHaveLength(
        3,
      );
      expect(lane.session.deliveredOfKind("markAllAnswered")).toEqual([]);
      expect(
        events.filter((event) => event.kind === "mark-all-answered"),
      ).toEqual([]);
    });

    /** An adapter whose consumer runs `onStanding` for each `standing` it is told. */
    function adapterReacting(
      lane: FakeEpicIndexLane,
      onStanding: (watermark: string | null) => void,
    ) {
      const events: EpicIndexLaneEvent[] = [];
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        readMarks: () => null,
        heldRevision: () => null,
      });
      adapter.attach({
        emit: (event) => {
          events.push(event);
          if (event.kind !== "standing") return;
          onStanding(
            event.readMarks.state === "issued"
              ? event.readMarks.watermark
              : null,
          );
        },
      });
      return { adapter, events };
    }

    it("sends a subscription replaced from the callback for a buffered advancing standing no answer for the old id after a held outage resumes", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      let reconnectAt: string | null = null;
      const { adapter, events } = adapterReacting(lane, (watermark) => {
        if (watermark === null || watermark !== reconnectAt) return;
        reconnectAt = null;
        lane.session.drop();
        lane.session.connect();
      });
      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      lane.upsert([entryOf("m1", { activity: "9" })]);
      lane.publishCut("5");
      adapter.pin([{ artifactId: "m1", grade: "row" }]);
      adapter.markAllRead("r1");
      lane.session.hold();
      lane.publishCut("9");
      reconnectAt = "9";

      lane.session.resume();

      expect(reconnectAt).toBeNull();
      expect(
        events.filter((event) => event.kind === "mark-all-answered"),
      ).toEqual([]);
    });

    /** The `standing` and answer events, as `standing 9`, `answer r1`. */
    function sequence(events: readonly EpicIndexLaneEvent[]): string[] {
      return events.flatMap((event) => {
        if (event.kind === "mark-all-answered") {
          return [`answer ${event.requestId}`];
        }
        if (event.kind !== "standing") return [];
        return [
          event.readMarks.state === "issued"
            ? `standing ${event.readMarks.watermark}`
            : `standing ${event.readMarks.state}`,
        ];
      });
    }

    it("delivers the buffered answer to the client before an epoch change its callback for the advancing standing provokes, as a held outage resumes", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      let changeAt: string | null = null;
      const { adapter, events } = adapterReacting(lane, (watermark) => {
        if (watermark === null || watermark !== changeAt) return;
        changeAt = null;
        lane.changeAuthorityEpoch("epoch-2");
      });
      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      lane.upsert([entryOf("m1", { activity: "9" })]);
      lane.publishCut("5");
      adapter.pin([{ artifactId: "m1", grade: "row" }]);
      adapter.markAllRead("r1");
      lane.session.hold();
      lane.publishCut("9");
      const before = events.length;
      changeAt = "9";

      lane.session.resume();

      expect(sequence(events.slice(before))).toEqual([
        "standing 9",
        "answer r1",
        "standing 9",
      ]);
      expect(
        events
          .filter((event) => event.kind === "mark-all-answered")
          .map((event) => event.outcome),
      ).toEqual(["issued"]);
    });

    it("delivers both answers of two mark-alls before an epoch change provoked from the second's standing", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      let adapterRef: EpicIndexLaneAdapter | null = null;
      let secondAsked = false;
      let epochChanged = false;
      const { adapter, events } = adapterReacting(lane, (watermark) => {
        if (watermark === "9" && !secondAsked) {
          secondAsked = true;
          lane.upsert([entryOf("m2", { activity: "12" })]);
          adapterRef?.markAllRead("r2");
        }
        if (watermark === "12" && !epochChanged) {
          epochChanged = true;
          lane.changeAuthorityEpoch("epoch-2");
        }
      });
      adapterRef = adapter;
      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      lane.upsert([entryOf("m1", { activity: "9" })]);
      const before = events.length;

      adapter.markAllRead("r1");

      const order = sequence(events.slice(before));
      expect(order).toEqual([
        "standing 9",
        "answer r1",
        "standing 12",
        "answer r2",
        "standing 12",
      ]);
      expect(
        events
          .filter((event) => event.kind === "mark-all-answered")
          .map((event) => [event.requestId, event.outcome]),
      ).toEqual([
        ["r1", "issued"],
        ["r2", "issued"],
      ]);
    });

    it("declares a subscription only after its own first standing when the consumer ends the previous one from the callback for its buffered standing", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      let reconnectAt: string | null = null;
      const { adapter, events } = adapterReacting(lane, (watermark) => {
        if (watermark === null || watermark !== reconnectAt) return;
        reconnectAt = null;
        lane.session.drop();
        adapter.markAllRead("r2");
        lane.history = "history-2";
        lane.publishCut("9");
        lane.session.connect();
      });
      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      lane.upsert([entryOf("m1", { activity: "9" })]);
      lane.publishCut("5");
      adapter.pin([{ artifactId: "m1", grade: "row" }]);
      adapter.markAllRead("r1");
      lane.session.hold();
      lane.publishCut("9");
      const before = events.length;
      reconnectAt = "9";

      lane.session.resume();

      expect(
        events
          .slice(before)
          .filter(
            (event) =>
              event.kind === "standing" ||
              event.kind === "declared" ||
              event.kind === "subscription-ended",
          )
          .map((event) =>
            event.kind === "standing"
              ? `standing ${event.readMarks.state}`
              : event.kind,
          ),
      ).toEqual([
        "standing issued",
        "subscription-ended",
        "standing issued",
        "declared",
      ]);
      expect(
        lane.session.sentOfKind("markAllRead").map((frame) => frame.requestId),
      ).toEqual(["r1"]);
    });

    it("declares a subscription ended from the callback for a level dropped while redeclaring only once its own first standing arrives", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const events: EpicIndexLaneEvent[] = [];
      let reconnectOnUncovered = false;
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        readMarks: () => null,
        heldRevision: () => null,
      });
      adapter.attach({
        emit: (event) => {
          events.push(event);
          if (event.kind !== "level-uncovered" || !reconnectOnUncovered) return;
          reconnectOnUncovered = false;
          lane.session.drop();
          lane.setWithheld(null);
          lane.history = "history-2";
          lane.publishCut("9");
          lane.session.connect();
        },
      });
      adapter.watch([
        { levelId: "plain", key: ROOT_LEVEL, ranges: FIRST_TEN },
        { levelId: "unread", key: UNREAD_ROOT_LEVEL, ranges: FIRST_TEN },
      ]);
      const watchesBefore = lane.session.sentOfKind("watch").length;
      const declaredBefore = events.filter(
        (event) => event.kind === "declared",
      ).length;
      lane.session.drop();
      lane.setWithheld("historyNotEstablished");
      reconnectOnUncovered = true;
      const before = events.length;

      lane.session.connect();

      expect(
        events
          .slice(before)
          .filter(
            (event) =>
              event.kind === "standing" ||
              event.kind === "declared" ||
              event.kind === "level-uncovered" ||
              event.kind === "subscription-ended",
          )
          .map((event) =>
            event.kind === "standing"
              ? `standing ${event.readMarks.state}`
              : event.kind,
          ),
      ).toEqual([
        "standing withheld",
        "level-uncovered",
        "subscription-ended",
        "standing issued",
        "declared",
      ]);
      expect(lane.sessions).toHaveLength(1);
      expect(
        lane.session
          .sentOfKind("watch")
          .slice(watchesBefore)
          .map((frame) => frame.levels.map((level) => level.levelId)),
      ).toEqual([["plain"]]);
      expect(
        events.filter((event) => event.kind === "declared").length -
          declaredBefore,
      ).toBe(1);
    });

    it("sends both frames of a split watch made on the replacement from the callback that replaced the subscription", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const events: EpicIndexLaneEvent[] = [];
      let result: EpicIndexCoverageResult | null = null;
      let replaceOnStanding = false;
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        readMarks: () => null,
        heldRevision: () => null,
      });
      adapter.attach({
        emit: (event) => {
          events.push(event);
          if (event.kind !== "standing" || !replaceOnStanding) return;
          replaceOnStanding = false;
          adapter.resubscribe();
          result = adapter.watch([
            { levelId: "plain", key: ROOT_LEVEL, ranges: FIRST_TEN },
            { levelId: "unread", key: UNREAD_ROOT_LEVEL, ranges: FIRST_TEN },
          ]);
        },
      });
      adapter.pin([{ artifactId: "a00000", grade: "row" }]);
      replaceOnStanding = true;

      lane.setIndexConfirmed(false);

      expect(result).toEqual({ kind: "accepted" });
      expect(lane.sessions).toHaveLength(2);
      expect(
        lane.sessions[1]
          .sentOfKind("watch")
          .map((frame) => frame.levels.map((level) => level.levelId)),
      ).toEqual([["plain"], ["unread"]]);
      expect(
        events
          .filter((event) => event.kind === "range")
          .map((event) => event.levelId)
          .sort(),
      ).toEqual(["plain", "unread"]);
    });

    it("sends a subscription the consumer ends from the first range callback of a split watch only the first frame, and declares the replacement once, through openClient", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const events: EpicIndexLaneEvent[] = [];
      let reconnectOnRange = true;
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        readMarks: () => null,
        heldRevision: () => null,
      });
      adapter.watch([
        { levelId: "plain", key: ROOT_LEVEL, ranges: FIRST_TEN },
        { levelId: "unread", key: UNREAD_ROOT_LEVEL, ranges: FIRST_TEN },
      ]);
      adapter.attach({
        emit: (event) => {
          events.push(event);
          if (event.kind !== "range" || !reconnectOnRange) return;
          reconnectOnRange = false;
          lane.session.drop();
          lane.session.connect();
        },
      });

      expect(lane.sessions).toHaveLength(1);
      expect(
        lane.session
          .sentOfKind("watch")
          .map((frame) => frame.levels.map((level) => level.levelId)),
      ).toEqual([["plain"], ["plain"], ["unread"]]);
      expect(events.filter((event) => event.kind === "declared")).toHaveLength(
        1,
      );
    });

    it("answers a client frame sent from outside any frame handler before the send returns", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const { adapter, events } = adapterReacting(lane, () => undefined);
      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      lane.upsert([entryOf("m1", { activity: "9" })]);
      const before = events.length;

      adapter.markAllRead("r1");

      expect(sequence(events.slice(before))).toEqual([
        "standing 9",
        "answer r1",
      ]);
    });

    it("answers a held mark-all historyMismatch at once when the lane's history changes, and ignores a later cut", () => {
      const h = heldRig();
      h.adapter.markAllRead("r1");
      expect(answers(h)).toEqual([]);

      h.lane.history = "history-2";
      expect(answers(h)).toEqual([["r1", "historyMismatch"]]);
      h.lane.publishCut("3");

      expect(answers(h)).toEqual([["r1", "historyMismatch"]]);
    });

    it("delivers the advancing standing, then the answer, then a withheld standing the consumer provoked from the first", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const { adapter, events } = adapterReacting(lane, (watermark) => {
        if (watermark === "9") lane.setWithheld("historyNotEstablished");
      });
      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      lane.upsert([entryOf("m1", { activity: "9" })]);

      adapter.markAllRead("r1");

      expect(
        lane.session.deliveredFrames
          .filter(
            (frame) =>
              frame.kind === "standing" || frame.kind === "markAllAnswered",
          )
          .map((frame) =>
            frame.kind === "standing"
              ? `standing ${frame.readMarks.state}`
              : `answer ${frame.outcome}`,
          ),
      ).toEqual([
        "standing issued",
        "standing issued",
        "answer issued",
        "standing withheld",
      ]);
      expect(
        events
          .filter((event) => event.kind === "mark-all-answered")
          .map((event) => event.outcome),
      ).toEqual(["issued"]);
    });

    it("answers a mark-all naming another history than the connection's historyMismatch, with no refusal", () => {
      const h = harness({ autoConnect: true, mode: "sync" });

      session(h).sendClientFrame(
        {
          kind: "markAllRead",
          hasBinaryPayload: false,
          requestId: "r1",
          history: "history-other",
        },
        null,
      );

      expect(
        h
          .eventsOfKind("mark-all-answered")
          .map((event) => [event.requestId, event.outcome]),
      ).toEqual([["r1", "historyMismatch"]]);
      expect(h.eventsOfKind("mark-refused")).toEqual([]);
    });
  });

  describe("read marks", () => {
    it("sends a mark and a mark-all under a standing that names a history", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.upsert([entryOf("m1", { activity: "5" })]);

      expect(h.adapter.markRead("m1", "5")).toBe("sent");
      expect(h.adapter.markAllRead("r1")).toBe("sent");

      expect(session(h).sentOfKind("markRead")).toEqual([
        expect.objectContaining({
          history: "history-1",
          artifactId: "m1",
          activity: "5",
        }),
      ]);
      expect(session(h).sentOfKind("markAllRead")).toEqual([
        expect.objectContaining({ history: "history-1", requestId: "r1" }),
      ]);
    });

    it("defers a mark before the first standing", () => {
      const h = harness({ autoConnect: false, mode: "sync" });

      expect(h.adapter.markRead("m1", "5")).toBe("deferred");
      expect(h.adapter.markAllRead("r1")).toBe("deferred");
      expect(session(h).sentFrames).toEqual([]);
    });

    it("defers a mark between connections", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      session(h).drop();

      expect(h.adapter.markRead("m1", "5")).toBe("deferred");
      expect(h.adapter.markAllRead("r1")).toBe("deferred");
      expect(session(h).sentOfKind("markRead")).toEqual([]);
    });

    it("withholds a mark while read state is withheld", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.lane.setWithheld("historyNotEstablished");

      expect(h.adapter.markRead("m1", "5")).toBe("withheld");
      expect(h.adapter.markAllRead("r1")).toBe("withheld");
      expect(session(h).sentOfKind("markRead")).toEqual([]);
      expect(session(h).sentOfKind("markAllRead")).toEqual([]);
    });
  });
});
