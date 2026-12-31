/**
 * `IndexLevelHold.setAnchors`: rows a reader places other levels under are
 * kept by the cache bound while it holds the level, without the lane covering
 * them.
 */
import { afterEach, describe, expect, it } from "vitest";
import { EPIC_INDEX_MAX_RANGES } from "@traycer/protocol/host/epic/index-subscribe";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  indexStreamClientFactory,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "../artifact-index-stream-session";
import type {
  ArtifactIndexSession,
  IndexLevelHold,
} from "../artifact-index-session";
import {
  canonicalIndexLevelKey,
  indexLevelOf,
  indexLevelRowAt,
} from "../artifact-index-store";

/** More rows than the cache bound holds, so scrolling through them evicts. */
const ROWS = EPIC_INDEX_MAX_RANGES * 100 + 1_200;
const ANCHOR = 150;

interface Rig {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  /** Scheduled work not run yet. */
  pending(): number;
  settle(): void;
}

const openedSessions: ArtifactIndexSession[] = [];

function openRig(): Rig {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(rootEntries(ROWS));
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-anchors",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    now: () => 0,
  });
  openedSessions.push(session);
  return {
    lane,
    session,
    pending: () => tasks.length,
    settle: () => {
      for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) {
        task();
      }
    },
  };
}

/** Reads the whole level a page at a time, so its early pages end up cached. */
function scrollThrough(r: Rig, hold: IndexLevelHold): void {
  for (let start = 0; start < ROWS; start += 100) {
    hold.setWindow({ start, end: start + 30 });
    r.settle();
  }
}

function rowAt(r: Rig, offset: number): boolean {
  const level = indexLevelOf(
    r.session.store.getState(),
    canonicalIndexLevelKey(ROOT_LEVEL),
  );
  return level !== null && indexLevelRowAt(level, offset) !== null;
}

function watchCount(r: Rig): number {
  return r.lane.session.sentOfKind("watch").length;
}

afterEach(() => {
  for (const session of openedSessions.splice(0)) session.dispose();
});

describe("artifact index session: anchored rows", () => {
  it("evicts the rows a long scroll leaves behind, an anchored row's range and the covered ones aside", () => {
    const r = openRig();
    const hold = r.session.holdLevel(ROOT_LEVEL);
    hold.setAnchors([ANCHOR]);

    scrollThrough(r, hold);

    expect(rowAt(r, ANCHOR)).toBe(true);
    // The range before it was read first and is not anchored: gone.
    expect(rowAt(r, 10)).toBe(false);
    // And the rows of the window itself.
    expect(rowAt(r, ROWS - 10)).toBe(true);
  });

  it("protects an anchor without covering it: the watched ranges do not change", () => {
    const r = openRig();
    const hold = r.session.holdLevel(ROOT_LEVEL);
    hold.setWindow({ start: 5_000, end: 5_030 });
    r.settle();
    const watches = watchCount(r);
    const covered = r.lane.session.sentOfKind("watch").at(-1)?.levels;

    hold.setAnchors([ANCHOR]);
    r.settle();

    expect(watchCount(r)).toBe(watches);
    expect(r.lane.session.sentOfKind("watch").at(-1)?.levels).toBe(covered);
  });

  it("takes the same offsets again as no change", () => {
    const r = openRig();
    const hold = r.session.holdLevel(ROOT_LEVEL);
    hold.setAnchors([ANCHOR, 400]);
    r.settle();

    hold.setAnchors([ANCHOR, 400]);

    expect(r.pending()).toBe(0);
  });

  it("keeps its anchors when the window moves, including to nothing", () => {
    const r = openRig();
    const hold = r.session.holdLevel(ROOT_LEVEL);
    hold.setAnchors([ANCHOR]);
    hold.setWindow({ start: 0, end: 30 });
    r.settle();
    hold.setWindow(null);
    r.settle();

    hold.setWindow({ start: ROWS - 30, end: ROWS });
    scrollThrough(r, hold);

    expect(rowAt(r, ANCHOR)).toBe(true);
  });

  it("drops a holder's anchors when it releases, and keeps another holder's", () => {
    const r = openRig();
    const anchoring = r.session.holdLevel(ROOT_LEVEL);
    const other = r.session.holdLevel(ROOT_LEVEL);
    anchoring.setAnchors([ANCHOR]);
    scrollThrough(r, other);
    expect(rowAt(r, ANCHOR)).toBe(true);

    anchoring.release();
    r.settle();
    other.setWindow({ start: 0, end: 30 });
    r.settle();
    scrollThrough(r, other);

    expect(rowAt(r, ANCHOR)).toBe(false);
  });
});
