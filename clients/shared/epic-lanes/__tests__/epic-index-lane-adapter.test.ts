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
  NO_FILTER,
  entryOf,
  indexStreamClientFactory,
  levelKey,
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

/** A second level of the same task root, under another order. */
const OTHER_ROOT_LEVEL: EpicIndexLevelKey = levelKey(
  { kind: "root" },
  { field: "updated", direction: "desc" },
  NO_FILTER,
);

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

/**
 * What the server says when a coverage frame's generation did not rise; the
 * adapter replaces the subscription on it. Handed to the client directly, so a
 * test can send it from inside the handling of another frame.
 */
function refuseGeneration(lane: FakeEpicIndexLane): void {
  lane.session.deliverUnparsed({
    kind: "refused",
    hasBinaryPayload: false,
    authorityEpoch: lane.authorityEpoch,
    refusal: { target: "coverage", frame: "watch", generation: 1 },
    reason: { reason: "generationNotIncreasing" },
  });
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

    it("tells the consumer a watch is going out before it goes, and whether it re-sends held coverage", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert(rootEntries(3));
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        heldRevision: () => null,
      });
      const log: string[] = [];
      adapter.attach({
        emit: (event) => {
          if (event.kind === "watch-sent") {
            log.push(
              `watch-sent ${event.levelIds.join(",")} ${String(event.redeclared)} after ${String(lane.session.sentOfKind("watch").length)} frames`,
            );
          }
          if (event.kind === "range") log.push(`range ${event.levelId}`);
        },
      });

      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      lane.session.drop();
      lane.session.connect();

      // The answer to a watch comes inside its send, after the notice.
      expect(log).toEqual([
        "watch-sent L1 false after 0 frames",
        "range L1",
        "watch-sent L1 true after 1 frames",
        "range L1",
      ]);
    });

    /** An adapter over a sync fake lane, whose consumer `onSent` hears every `watch-sent`. */
    function withNotice(onSent: (adapter: EpicIndexLaneAdapter) => void): {
      readonly lane: FakeEpicIndexLane;
      readonly adapter: EpicIndexLaneAdapter;
      readonly events: EpicIndexLaneEvent[];
    } {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert(rootEntries(30));
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        heldRevision: () => null,
      });
      const events: EpicIndexLaneEvent[] = [];
      adapter.attach({
        emit: (event) => {
          events.push(event);
          if (event.kind === "watch-sent") onSent(adapter);
        },
      });
      return { lane, adapter, events };
    }

    it("sends no frame, and throws nothing, when the consumer detaches while told of a watch", () => {
      const { lane, adapter } = withNotice((a) => {
        a.detach();
      });

      expect(() => {
        adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      }).not.toThrow();

      expect(lane.session.sentOfKind("watch")).toEqual([]);
    });

    it("sends a watch the consumer makes while told of one first, and the told one after it with the coverage then held, under a later generation", () => {
      let nested = false;
      const { lane, adapter, events } = withNotice((a) => {
        if (nested) return;
        nested = true;
        a.watch([
          { levelId: "L1", key: ROOT_LEVEL, ranges: [{ start: 0, count: 5 }] },
          { levelId: "L2", key: OTHER_ROOT_LEVEL, ranges: FIRST_TEN },
        ]);
      });

      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);

      const frames = lane.session.sentOfKind("watch");
      expect(frames.map((frame) => frame.generation)).toEqual([1, 2]);
      expect(
        frames.map((frame) =>
          frame.levels.map((level) => [level.levelId, level.ranges[0].count]),
        ),
      ).toEqual([
        [
          ["L1", 5],
          ["L2", 10],
        ],
        [["L1", 5]],
      ]);
      // The answers to both frames are taken, the older one's first.
      expect(
        ranges(events).map((event) => [event.levelId, event.range.count]),
      ).toEqual([
        ["L1", 5],
        ["L2", 10],
        ["L1", 5],
      ]);
    });

    it("sends the outer frame of a subscription the consumer's own handler ended by a reconnect never, and declares once on the new one", () => {
      let reconnected = false;
      const rig = withNotice(() => {
        if (reconnected) return;
        reconnected = true;
        rig.lane.session.requestReconnect();
      });

      rig.adapter.watch([
        { levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN },
      ]);

      const frames = rig.lane.session.sentOfKind("watch");
      expect(frames).toHaveLength(1);
      expect(frames[0].levels.map((level) => level.levelId)).toEqual(["L1"]);
    });

    it("leaves a level out of the frame when the consumer unwatches it while told, and sends none when none is left", () => {
      const first = withNotice((a) => {
        a.unwatch(["L2"]);
      });
      first.adapter.watch([
        { levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN },
        { levelId: "L2", key: OTHER_ROOT_LEVEL, ranges: FIRST_TEN },
      ]);
      expect(
        first.lane.session
          .sentOfKind("watch")
          .map((frame) => frame.levels.map((level) => level.levelId)),
      ).toEqual([["L1"]]);

      const second = withNotice((a) => {
        a.unwatch(["L1"]);
      });
      second.adapter.watch([
        { levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN },
      ]);
      expect(second.lane.session.sentOfKind("watch")).toEqual([]);
    });

    it("sends every level of one request in a single watch frame, and declares them in one frame on a reconnect", () => {
      const h = harness({ autoConnect: true, mode: "sync" });
      h.adapter.watch([
        { levelId: "plain", key: ROOT_LEVEL, ranges: FIRST_TEN },
        { levelId: "other", key: OTHER_ROOT_LEVEL, ranges: FIRST_TEN },
      ]);

      session(h).drop();
      session(h).connect();

      expect(
        session(h)
          .sentOfKind("watch")
          .map((frame) => frame.levels.map((level) => level.levelId)),
      ).toEqual([
        ["plain", "other"],
        ["plain", "other"],
      ]);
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
        { levelId: "B", key: OTHER_ROOT_LEVEL, ranges: FIRST_TEN },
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
        heldRevision: () => null,
      });
      let replaced = false;
      adapter.attach({
        emit: (event) => {
          events.push(event);
          if (event.kind === "standing" && !replaced) {
            replaced = true;
            refuseGeneration(lane);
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

    it("keeps the replacement as the client when its predecessor's first standing arrives inside the factory and a generation refusal replaces the subscription from it", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert(rootEntries(3));
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        heldRevision: () => null,
      });
      let replaced = false;
      adapter.attach({
        emit: (event) => {
          if (event.kind === "standing" && !replaced) {
            replaced = true;
            refuseGeneration(lane);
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

  describe("pin answer frames", () => {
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

  describe("frames buffered in a held outage", () => {
    it("delivers the buffered standings to the client before an epoch change its callback provokes, as the outage resumes", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const events: EpicIndexLaneEvent[] = [];
      let changed = false;
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        heldRevision: () => null,
      });
      adapter.attach({
        emit: (event) => {
          events.push(event);
          if (event.kind !== "standing" || event.indexConfirmed || changed) {
            return;
          }
          changed = true;
          lane.changeAuthorityEpoch("epoch-2");
        },
      });
      lane.session.hold();
      lane.setIndexConfirmed(false);
      lane.setIndexConfirmed(true);
      const before = events.length;

      lane.session.resume();

      expect(
        events
          .slice(before)
          .filter((event) => event.kind === "standing")
          .map((event) => `${event.authorityEpoch}:${event.indexConfirmed}`),
      ).toEqual(["epoch-1:false", "epoch-1:true", "epoch-2:true"]);
    });

    it("declares a subscription only after its own first standing when the consumer ends the previous one from the callback for a buffered standing", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const events: EpicIndexLaneEvent[] = [];
      let reconnect = false;
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        heldRevision: () => null,
      });
      adapter.attach({
        emit: (event) => {
          events.push(event);
          if (event.kind !== "standing" || !reconnect) return;
          reconnect = false;
          lane.session.drop();
          lane.session.connect();
        },
      });
      adapter.watch([{ levelId: "L1", key: ROOT_LEVEL, ranges: FIRST_TEN }]);
      lane.session.hold();
      lane.setIndexConfirmed(false);
      const before = events.length;
      reconnect = true;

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
          .map((event) => event.kind),
      ).toEqual(["standing", "subscription-ended", "standing", "declared"]);
    });
  });

  describe("a subscription replaced from a callback", () => {
    it("declares the replacement once and sends its levels in one watch frame when the consumer ends the subscription from the first range callback", () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      const events: EpicIndexLaneEvent[] = [];
      let reconnectOnRange = true;
      const adapter = createEpicIndexLaneAdapter({
        epicId: "epic-1",
        streamClientFactory: indexStreamClientFactory(lane),
        heldRevision: () => null,
      });
      adapter.watch([
        { levelId: "plain", key: ROOT_LEVEL, ranges: FIRST_TEN },
        { levelId: "other", key: OTHER_ROOT_LEVEL, ranges: FIRST_TEN },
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
      ).toEqual([
        ["plain", "other"],
        ["plain", "other"],
      ]);
      expect(events.filter((event) => event.kind === "declared")).toHaveLength(
        1,
      );
    });
  });
});
