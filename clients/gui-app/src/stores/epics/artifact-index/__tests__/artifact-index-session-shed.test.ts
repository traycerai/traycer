/**
 * What a session gives back for memory pressure (`shedCache`) and how it
 * counts what it holds (`memory`): the cache goes first, rows before released
 * answers, and nothing a reader holds goes with it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  indexStreamClientFactory,
  levelKey,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "../artifact-index-stream-session";
import type { ArtifactIndexSession } from "../artifact-index-session";
import {
  canonicalIndexLevelKey,
  indexHeldRowCount,
  indexLevelOf,
  indexLevelRowAt,
  indexPinOf,
} from "../artifact-index-store";

const ROWS = 20;
const SHOWN = { start: 0, end: 5 };
const CACHED_LEVEL = levelKey(
  { kind: "root" },
  { field: "name", direction: "desc" },
);
const NOTHING_MORE_THAN_ENOUGH = Number.MAX_SAFE_INTEGER;

interface Rig {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  /** Runs the coverage work the session scheduled, until none is left. */
  settle(): void;
}

const openedSessions: ArtifactIndexSession[] = [];

function openRig(): Rig {
  return openRigOf(ROWS);
}

function openRigOf(rows: number): Rig {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(rootEntries(rows));
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-shed",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    now: () => 0,
  });
  openedSessions.push(session);
  return {
    lane,
    session,
    settle: () => {
      for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) {
        task();
      }
    },
  };
}

function rowsOf(rig: Rig, key: typeof ROOT_LEVEL): number {
  const level = indexLevelOf(
    rig.session.store.getState(),
    canonicalIndexLevelKey(key),
  );
  return (
    level?.ranges.reduce((rows, range) => rows + range.rows.length, 0) ?? 0
  );
}

/** What a pin draws before the lane answers it: its last answer, if one was kept. */
function drawnAnswer(rig: Rig, id: string): unknown {
  const pin = indexPinOf(rig.session.store.getState(), id);
  return pin?.answer ?? pin?.previous ?? null;
}

/** The task root shown and held, and a second level read and let go: its rows are cache. */
function withShownAndCachedLevels(): Rig {
  const rig = openRig();
  rig.session.holdLevel(ROOT_LEVEL).setWindow(SHOWN);
  const cached = rig.session.holdLevel(CACHED_LEVEL);
  cached.setWindow({ start: 0, end: ROWS });
  rig.settle();
  cached.release();
  rig.settle();
  return rig;
}

/** `ids` pinned, answered and let go: their answers are kept to draw a re-pin. */
function releasePinsOf(rig: Rig, ids: readonly string[]): void {
  const releases = ids.map((id) => rig.session.acquirePin(id, "row"));
  rig.settle();
  for (const release of releases) release();
  rig.settle();
}

const FAR_ROWS = 700;
const FAR_WINDOW = { start: 600, end: 620 };

/**
 * The root level's first page read, then its window moved far away: the page
 * is no longer covered, and its rows at `anchors` are the only ones a reader
 * still places things under.
 */
function pageLeftAnchored(rig: Rig, anchors: number[]): void {
  const hold = rig.session.holdLevel(ROOT_LEVEL);
  hold.setAnchors(anchors);
  hold.setWindow({ start: 0, end: 20 });
  rig.settle();
  hold.setWindow(FAR_WINDOW);
  rig.session.flush();
  rig.settle();
}

function rowHeld(rig: Rig, offset: number): boolean {
  const level = indexLevelOf(
    rig.session.store.getState(),
    canonicalIndexLevelKey(ROOT_LEVEL),
  );
  return level !== null && indexLevelRowAt(level, offset) !== null;
}

afterEach(() => {
  for (const session of openedSessions.splice(0)) session.dispose();
});

describe("shedCache", () => {
  it("takes the cached rows before the released answers, and the answers once the rows are not enough", () => {
    const rig = withShownAndCachedLevels();
    releasePinsOf(rig, ["a00001", "a00002"]);
    expect(rowsOf(rig, CACHED_LEVEL)).toBe(ROWS);
    const before = rig.session.memory();

    const freed = rig.session.shedCache(1);

    expect(rowsOf(rig, CACHED_LEVEL)).toBe(0);
    expect(freed).toBe(before.heapBytes - rig.session.memory().heapBytes);
    // The rows were enough: the answers are still there to draw a re-pin.
    const release = rig.session.acquirePin("a00001", "row");
    expect(drawnAnswer(rig, "a00001")).not.toBeNull();
    release();
    rig.settle();

    rig.session.shedCache(NOTHING_MORE_THAN_ENOUGH);

    const repin = rig.session.acquirePin("a00001", "row");
    expect(drawnAnswer(rig, "a00001")).toBeNull();
    repin();
  });

  it("reaches the released answers once the rows left uncovered are only a reader's anchors", () => {
    const rig = openRigOf(FAR_ROWS);
    pageLeftAnchored(rig, [5]);
    releasePinsOf(rig, ["a00001", "a00002"]);
    expect(rowHeld(rig, 50)).toBe(true);

    rig.session.shedCache(NOTHING_MORE_THAN_ENOUGH);

    expect(rowHeld(rig, 50)).toBe(false);
    expect(rowHeld(rig, 5)).toBe(true);
    expect(rig.session.memory().cacheBytes).toBe(0);
    const repin = rig.session.acquirePin("a00001", "row");
    expect(drawnAnswer(rig, "a00001")).toBeNull();
    repin();
  });

  it("never gives back a negative size, nor grows, for an uncovered page whose rows are all anchors but one", () => {
    const rig = openRigOf(FAR_ROWS);
    pageLeftAnchored(
      rig,
      Array.from({ length: 99 }, (_, offset) => offset),
    );
    const before = rig.session.memory();
    expect(before.cacheBytes).toBeGreaterThanOrEqual(0);

    const freed = rig.session.shedCache(NOTHING_MORE_THAN_ENOUGH);

    expect(freed).toBeGreaterThanOrEqual(0);
    expect(rig.session.memory().heapBytes).toBeLessThanOrEqual(
      before.heapBytes,
    );
    expect(rig.session.memory().cacheBytes).toBeGreaterThanOrEqual(0);
  });

  it("leaves the rows a reader shows, the pins it holds and the cache of nothing else", () => {
    const rig = withShownAndCachedLevels();
    const held = rig.session.acquirePin("a00003", "row");
    rig.settle();

    rig.session.shedCache(NOTHING_MORE_THAN_ENOUGH);

    expect(rowsOf(rig, ROOT_LEVEL)).toBe(ROWS);
    expect(rowsOf(rig, CACHED_LEVEL)).toBe(0);
    expect(
      indexPinOf(rig.session.store.getState(), "a00003")?.answer,
    ).not.toBeNull();
    expect(rig.session.memory().cacheBytes).toBe(0);
    held();
  });

  it("gives back nothing for no bytes", () => {
    const rig = withShownAndCachedLevels();
    const before = rig.session.memory();

    expect(rig.session.shedCache(0)).toBe(0);

    expect(rig.session.memory()).toEqual(before);
    expect(rowsOf(rig, CACHED_LEVEL)).toBe(ROWS);
  });

  it("starts no fetch: no coverage or pin goes to the lane, now or at the next flush", () => {
    const rig = withShownAndCachedLevels();
    const held = rig.session.acquirePin("a00003", "row");
    rig.settle();
    const watches = rig.lane.session.sentOfKind("watch").length;
    const pins = rig.lane.session.sentOfKind("pin").length;

    rig.session.shedCache(NOTHING_MORE_THAN_ENOUGH);
    rig.settle();
    rig.session.flush();
    rig.settle();

    expect(rig.lane.session.sentOfKind("watch")).toHaveLength(watches);
    expect(rig.lane.session.sentOfKind("pin")).toHaveLength(pins);
    held();
  });

  it("never refuses a read of a range the lane covers, however much was shed", () => {
    const rig = withShownAndCachedLevels();
    rig.session.shedCache(NOTHING_MORE_THAN_ENOUGH);
    rig.settle();

    const hold = rig.session.holdLevel(ROOT_LEVEL);
    hold.setWindow({ start: 0, end: ROWS });
    rig.settle();
    rig.lane.upsert(rootEntries(ROWS + 5));
    rig.settle();

    expect(rowsOf(rig, ROOT_LEVEL)).toBe(ROWS + 5);
    expect(indexHeldRowCount(rig.session.store.getState())).toBe(ROWS + 5);
    hold.release();
  });
});

describe("memory", () => {
  it("counts a re-pinned id's answer once, as the pin holds it", () => {
    const rig = openRig();
    const empty = rig.session.memory().heapBytes;
    const first = rig.session.acquirePin("a00001", "row");
    rig.settle();
    const pinned = rig.session.memory().heapBytes;
    first();
    rig.settle();

    const second = rig.session.acquirePin("a00001", "row");

    const repinned = rig.session.memory().heapBytes;
    const answer = pinned - empty;
    expect(answer).toBeGreaterThan(0);
    // The released answer and the pin hold one object: only its entry is new.
    expect(repinned - pinned).toBeLessThan(answer / 2);
    second();
  });

  it("splits what it holds into cache, pins and the rest", () => {
    const rig = withShownAndCachedLevels();
    const held = rig.session.acquirePin("a00003", "row");
    rig.settle();

    const { heapBytes, cacheBytes, pinBytes } = rig.session.memory();

    expect(pinBytes).toBeGreaterThan(0);
    expect(cacheBytes).toBeGreaterThan(0);
    expect(heapBytes).toBeGreaterThan(cacheBytes + pinBytes);
    rig.session.shedCache(NOTHING_MORE_THAN_ENOUGH);
    expect(rig.session.memory().cacheBytes).toBe(0);
    expect(rig.session.memory().pinBytes).toBe(pinBytes);
    held();
  });
});

describe("subscribeMemory", () => {
  it("tells a listener when a window moves or a hold lets go, before the store changes", () => {
    const rig = withShownAndCachedLevels();
    let told = 0;
    const stop = rig.session.subscribeMemory(() => {
      told += 1;
    });
    const hold = rig.session.holdLevel(CACHED_LEVEL);
    told = 0;

    hold.setWindow({ start: 0, end: 5 });
    expect(told).toBeGreaterThan(0);
    told = 0;

    hold.release();
    expect(told).toBeGreaterThan(0);
    stop();
  });

  it("tells a listener when the store changes, and no longer once it has stopped", () => {
    const rig = withShownAndCachedLevels();
    let told = 0;
    const stop = rig.session.subscribeMemory(() => {
      told += 1;
    });

    rig.lane.upsert(rootEntries(ROWS + 5));
    rig.settle();
    expect(told).toBeGreaterThan(0);

    stop();
    told = 0;
    rig.lane.upsert(rootEntries(ROWS + 10));
    rig.settle();
    expect(told).toBe(0);
  });
});
