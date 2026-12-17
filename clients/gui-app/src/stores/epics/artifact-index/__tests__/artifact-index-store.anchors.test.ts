/**
 * What the cache bound keeps of a range it evicts: the anchor rows, alone.
 */
import { describe, expect, it } from "vitest";
import type { EpicIndexLevelRow } from "@traycer/protocol/host/epic/index-subscribe";
import {
  ROOT_LEVEL,
  entryOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  INITIAL_ARTIFACT_INDEX_STATE,
  applyIndexLevelChanged,
  applyIndexRange,
  applyIndexRangeUnchanged,
  boundIndexCache,
  canonicalIndexLevelKey,
  ensureIndexLevel,
  heldRangeRevision,
  indexLevelOf,
  type ArtifactIndexState,
  type IndexCacheProtection,
  type IndexCacheTarget,
} from "../artifact-index-store";

const KEY = canonicalIndexLevelKey(ROOT_LEVEL);

it("restores the total and folder count of the exact whole range confirmed at an older revision", () => {
  const initial = ensureIndexLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, 0);
  const first = applyIndexRange(initial, KEY, {
    start: 0,
    count: 2,
    revision: "r1",
    total: 2,
    folders: 1,
    rows: [
      { row: "folder", path: "docs", name: "docs", childCount: 1 },
      rows(0, 1)[0],
    ],
    readAt: 1,
  });
  const newer = applyIndexLevelChanged(first, KEY, "r2", {
    total: 4,
    folders: 0,
  });
  expect(indexLevelOf(newer, KEY)).toMatchObject({
    revision: "r2",
    total: 4,
    folders: 0,
  });

  const confirmed = applyIndexRangeUnchanged(newer, KEY, {
    start: 0,
    count: 2,
    revision: "r1",
    readAt: 2,
  });

  expect(indexLevelOf(confirmed, KEY)).toMatchObject({
    revision: "r1",
    total: 2,
    folders: 1,
  });
});

function rows(start: number, count: number): EpicIndexLevelRow[] {
  return Array.from({ length: count }, (_, index) => ({
    row: "artifact",
    artifact: entryOf(`a${String(start + index).padStart(4, "0")}`, {})
      .artifact,
    childCount: 0,
  }));
}

function read(
  state: ArtifactIndexState,
  start: number,
  count: number,
  readAt: number,
): ArtifactIndexState {
  return applyIndexRange(state, KEY, {
    start,
    count,
    revision: "r1",
    total: 1_000,
    folders: 0,
    rows: rows(start, count),
    readAt,
  });
}

/** The root level holding pages 0 and 100, the second read later. */
function twoPages(): ArtifactIndexState {
  const state = ensureIndexLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, 0);
  return read(read(state, 0, 100, 1), 100, 100, 2);
}

function held(state: ArtifactIndexState): [number, number][] {
  return (indexLevelOf(state, KEY)?.ranges ?? []).map((range) => [
    range.start,
    range.rows.length,
  ]);
}

/** A bound of `maxCachedRows` rows of cache, with no bytes to shed, each row of a byte. */
function rowBound(maxCachedRows: number): IndexCacheTarget {
  return {
    maxCachedRows,
    shedBytes: 0,
    evictedBytes: (range, anchors) => range.rows.length - anchors.length,
  };
}

function keeping(
  spans: { start: number; end: number }[],
  anchors: number[],
): IndexCacheProtection {
  return new Map([[KEY, { spans, anchors }]]);
}

describe("boundIndexCache: anchored rows", () => {
  it("leaves of an evicted range exactly its anchor rows, as one-row ranges with its revision and read time", () => {
    const before = twoPages();
    const bounded = boundIndexCache(
      before,
      keeping([], [10, 150, 151]),
      rowBound(0),
    );

    expect(held(bounded.state)).toEqual([
      [10, 1],
      [150, 1],
      [151, 1],
    ]);
    const ranges = indexLevelOf(bounded.state, KEY)?.ranges ?? [];
    expect(ranges.map((range) => [range.revision, range.readAt])).toEqual([
      ["r1", 1],
      ["r1", 2],
      ["r1", 2],
    ]);
    expect(ranges[0].rows[0]).toBe(
      indexLevelOf(before, KEY)?.ranges[0].rows[10],
    );
  });

  it("does not count anchor rows as cache, so a range holding only anchors is not what the bound evicts", () => {
    const bounded = boundIndexCache(
      twoPages(),
      keeping([], [10, 150]),
      rowBound(100),
    );

    // 200 rows held, 2 anchored: 198 are cache, past 100, and the first range
    // alone (99 of them) brings it to 99.
    expect(bounded.cachedRows).toBe(99);
    expect(held(bounded.state)).toEqual([
      [10, 1],
      [100, 100],
    ]);
  });

  it("keeps an anchor row of a range that stays, in the range", () => {
    const bounded = boundIndexCache(
      twoPages(),
      keeping([{ start: 0, end: 1 }], [10]),
      rowBound(0),
    );

    expect(held(bounded.state)).toEqual([[0, 100]]);
  });

  it("replaces an anchor row by a later read over its page, as any overlapping range", () => {
    const bounded = boundIndexCache(twoPages(), keeping([], [10]), rowBound(0));

    const reread = read(bounded.state, 0, 100, 3);

    expect(held(reread)).toEqual([[0, 100]]);
  });

  it("evicts the rows again once the level is not held", () => {
    const anchored = boundIndexCache(
      twoPages(),
      keeping([], [10]),
      rowBound(0),
    ).state;

    const released = boundIndexCache(anchored, new Map(), rowBound(0));

    expect(indexLevelOf(released.state, KEY)).toBeNull();
  });
});

describe("applyIndexRange: a read narrower than a held range", () => {
  function readAt(
    state: ArtifactIndexState,
    start: number,
    count: number,
    revision: string,
  ): ArtifactIndexState {
    return applyIndexRange(state, KEY, {
      start,
      count,
      revision,
      total: 1_000,
      folders: 0,
      rows: rows(start, count),
      readAt: 5,
    });
  }

  function heldWhole(): ArtifactIndexState {
    return read(
      ensureIndexLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, 0),
      0,
      200,
      1,
    );
  }

  function revisions(state: ArtifactIndexState): [number, string][] {
    return (indexLevelOf(state, KEY)?.ranges ?? []).map((range) => [
      range.start,
      range.revision,
    ]);
  }

  it("keeps the part of the range outside the read, at its revision and with the same rows", () => {
    const before = heldWhole();
    const after = readAt(before, 0, 100, "r2");

    expect(held(after)).toEqual([
      [0, 100],
      [100, 100],
    ]);
    expect(revisions(after)).toEqual([
      [0, "r2"],
      [100, "r1"],
    ]);
    const kept = indexLevelOf(after, KEY)?.ranges[1].rows ?? [];
    const old = indexLevelOf(before, KEY)?.ranges[0].rows ?? [];
    expect(kept).toHaveLength(100);
    kept.forEach((row, index) => expect(row).toBe(old[100 + index]));
  });

  it("keeps both sides of a read in the middle of the range", () => {
    const after = readAt(heldWhole(), 50, 100, "r2");

    expect(held(after)).toEqual([
      [0, 50],
      [50, 100],
      [150, 50],
    ]);
    expect(revisions(after)).toEqual([
      [0, "r1"],
      [50, "r2"],
      [150, "r1"],
    ]);
  });

  it("keeps an anchor at a row the read left, through a bound that evicts the rest", () => {
    const narrowed = readAt(heldWhole(), 0, 100, "r2");

    const bounded = boundIndexCache(narrowed, keeping([], [150]), rowBound(0));

    expect(held(bounded.state)).toEqual([[150, 1]]);
    expect(bounded.cachedRows).toBe(0);
  });

  it("keeps a range whole, uncounted, when evicting it would free no bytes", () => {
    const bounded = boundIndexCache(heldWhole(), keeping([], [10]), {
      maxCachedRows: 0,
      shedBytes: 0,
      evictedBytes: () => 0,
    });

    expect(held(bounded.state)).toEqual([[0, 200]]);
    expect(bounded.cachedRows).toBe(0);
  });
});

describe("heldRangeRevision: only rows read whole", () => {
  function level(state: ArtifactIndexState) {
    const held = indexLevelOf(state, KEY);
    if (held === null) throw new Error("The level is not held.");
    return held;
  }

  function cutFromTwoHundred(): ArtifactIndexState {
    const whole = read(
      ensureIndexLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, 0),
      0,
      200,
      1,
    );
    return applyIndexRange(whole, KEY, {
      start: 0,
      count: 100,
      revision: "r1",
      total: 1_000,
      folders: 0,
      rows: rows(0, 100),
      readAt: 2,
    });
  }

  it("declares none for a range cut from another, and one again once its exact rows are read", () => {
    const cut = cutFromTwoHundred();

    expect(held(cut)).toEqual([
      [0, 100],
      [100, 100],
    ]);
    expect(heldRangeRevision(level(cut), { start: 0, count: 100 })).toBe("r1");
    expect(
      heldRangeRevision(level(cut), { start: 100, count: 100 }),
    ).toBeNull();

    const reread = read(cut, 100, 100, 3);

    expect(heldRangeRevision(level(reread), { start: 100, count: 100 })).toBe(
      "r1",
    );
  });

  it("declares none for the one-row range an eviction leaves of an anchor", () => {
    const bounded = boundIndexCache(twoPages(), keeping([], [10]), rowBound(0));

    expect(held(bounded.state)).toEqual([[10, 1]]);
    expect(
      heldRangeRevision(level(bounded.state), { start: 10, count: 1 }),
    ).toBeNull();
  });
});
