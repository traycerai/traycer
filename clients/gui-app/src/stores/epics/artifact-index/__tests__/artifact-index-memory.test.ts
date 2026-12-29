/**
 * The index memory sizer: a measure walks only what it has not sized before,
 * because the store replaces what it holds and never changes it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  entryOf,
  indexStreamClientFactory,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "../artifact-index-stream-session";
import { createIndexMemorySizer } from "../artifact-index-memory";
import type { EpicIndexLevelRow } from "@traycer/protocol/host/epic/index-subscribe";
import {
  INITIAL_ARTIFACT_INDEX_STATE,
  applyIndexRange,
  boundIndexCache,
  canonicalIndexLevelKey,
  ensureIndexLevel,
  indexLevelOf,
  indexPinOf,
  withoutAnswerContent,
  type ArtifactIndexState,
  type IndexCacheProtection,
} from "../artifact-index-store";
import { estimatedHeapBytes } from "@/stores/replica-memory/retained-value-size";

/** The objects the sizer walked: a string is sized by its length, never walked. */
const sized = vi.hoisted(() => ({ values: [] as object[] }));

vi.mock(
  "@/stores/replica-memory/retained-value-size",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/stores/replica-memory/retained-value-size")
      >();
    return {
      ...original,
      estimatedHeapBytes: (value: unknown): number => {
        if (typeof value === "object" && value !== null)
          sized.values.push(value);
        return original.estimatedHeapBytes(value);
      },
    };
  },
);

const NO_RELEASED_ANSWERS = new Map();
const NOTHING_PROTECTED = new Map();

function openedStore(rows: number): {
  readonly state: () => ArtifactIndexState;
  readonly pin: (id: string, grade: "row" | "content") => void;
  readonly dispose: () => void;
} {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(rootEntries(rows));
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-sizer",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    now: () => 0,
  });
  const hold = session.holdLevel(ROOT_LEVEL);
  const run = (): void => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) {
      task();
    }
  };
  hold.setWindow({ start: 0, end: rows });
  run();
  return {
    state: () => session.store.getState(),
    pin: (id, grade) => {
      session.acquirePin(id, grade);
      run();
    },
    dispose: () => session.dispose(),
  };
}

describe("the index memory sizer", () => {
  const stores: { dispose(): void }[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.dispose();
    sized.values.length = 0;
  });

  it("sizes what it has already sized no more, whole state or not", () => {
    const store = openedStore(10);
    stores.push(store);
    const sizer = createIndexMemorySizer();
    const first = sizer.measure(
      store.state(),
      NO_RELEASED_ANSWERS,
      NOTHING_PROTECTED,
    );
    expect(sized.values.length).toBeGreaterThan(0);
    sized.values.length = 0;

    const again = sizer.measure(
      store.state(),
      NO_RELEASED_ANSWERS,
      NOTHING_PROTECTED,
    );

    expect(sized.values).toHaveLength(0);
    expect(again).toEqual(first);
  });

  it("sizes only the identities a change brought, not the ones it kept", () => {
    const store = openedStore(10);
    stores.push(store);
    const sizer = createIndexMemorySizer();
    const before = sizer.measure(
      store.state(),
      NO_RELEASED_ANSWERS,
      NOTHING_PROTECTED,
    );
    const alreadySized = new Set<object>(sized.values);
    sized.values.length = 0;

    store.pin("a00001", "row");
    const after = sizer.measure(
      store.state(),
      NO_RELEASED_ANSWERS,
      NOTHING_PROTECTED,
    );

    expect(after.pinBytes).toBeGreaterThan(before.pinBytes);
    expect(sized.values.length).toBeGreaterThan(0);
    expect(sized.values.filter((value) => alreadySized.has(value))).toEqual([]);
  });

  it("sizes a released answer from what its pin already sized", () => {
    const store = openedStore(10);
    stores.push(store);
    const sizer = createIndexMemorySizer();
    store.pin("a00001", "row");
    const pinned = store.state();
    const answer = pinned.pins["a00001"]?.answer ?? null;
    if (answer === null || answer.state !== "live") {
      throw new Error("The pin was not answered live.");
    }
    sizer.measure(pinned, NO_RELEASED_ANSWERS, NOTHING_PROTECTED);
    sized.values.length = 0;

    // The pin is let go: its answer is only a released one now.
    sizer.measure(
      { ...pinned, pins: {} },
      new Map([["a00001", answer]]),
      NOTHING_PROTECTED,
    );

    const walked = new Set<object>(sized.values);
    expect(walked.has(answer)).toBe(false);
    expect(walked.has(answer.row)).toBe(false);
  });

  it("leaves out of a released answer the row a live pin still holds, under a wrapper without the content", () => {
    const store = openedStore(10);
    stores.push(store);
    store.pin("a00001", "content");
    const answered = store.state();
    const pin = indexPinOf(answered, "a00001");
    const released = pin?.answer ?? null;
    if (released === null || released.state !== "live") {
      throw new Error("The pin was not answered live.");
    }
    expect(released.content).not.toBeNull();
    // The id is pinned again at the row grade: its answer is a new wrapper
    // around the row the released answer holds too.
    const rowAnswer = withoutAnswerContent(released);
    expect(rowAnswer).not.toBe(released);
    const repinned: ArtifactIndexState = {
      ...answered,
      pins: {
        a00001: {
          ...pin,
          grade: "row",
          answer: rowAnswer,
          answeredGrade: "row",
          answeredUnder: null,
          previous: rowAnswer,
          retainedContent: null,
        },
      },
    };
    const sizer = createIndexMemorySizer();

    const shared = sizer.releasedAnswerBytes(repinned, "a00001", released);
    const alone = sizer.releasedAnswerBytes(
      { ...answered, pins: {} },
      "a00001",
      released,
    );

    expect(alone - shared).toBe(estimatedHeapBytes(released.row));
  });

  describe("rows the store keeps by identity", () => {
    const KEY = canonicalIndexLevelKey(ROOT_LEVEL);

    function rowsAt(start: number, count: number): EpicIndexLevelRow[] {
      return Array.from({ length: count }, (_, index) => ({
        row: "artifact",
        artifact: entryOf(`a${String(start + index).padStart(4, "0")}`, {})
          .artifact,
        childCount: 0,
      }));
    }

    function readRange(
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
        rows: rowsAt(start, count),
        readAt: 1,
      });
    }

    function heldPage(): ArtifactIndexState {
      return readRange(
        ensureIndexLevel(INITIAL_ARTIFACT_INDEX_STATE, ROOT_LEVEL, 0),
        0,
        200,
        "r1",
      );
    }

    function measureAfter(
      change: (state: ArtifactIndexState) => ArtifactIndexState,
      protection: IndexCacheProtection,
    ): { walkedBytes: number; rowBytes: number } {
      const sizer = createIndexMemorySizer();
      const before = heldPage();
      sizer.measure(before, NO_RELEASED_ANSWERS, protection);
      sized.values.length = 0;

      sizer.measure(change(before), NO_RELEASED_ANSWERS, protection);

      // What the sizer handed to the walker, taken as the walk's own size.
      const walked = [...sized.values];
      const walkedBytes = walked.reduce(
        (bytes, value) => bytes + estimatedHeapBytes(value),
        0,
      );
      const firstRow = indexLevelOf(before, KEY)?.ranges[0].rows[0];
      return { walkedBytes, rowBytes: estimatedHeapBytes(firstRow) };
    }

    it("walks no row again once a bound leaves one-row ranges for 150 anchors", () => {
      const protection: IndexCacheProtection = new Map([
        [
          KEY,
          {
            spans: [],
            anchors: Array.from({ length: 150 }, (_, offset) => offset),
          },
        ],
      ]);

      const { walkedBytes, rowBytes } = measureAfter(
        (state) =>
          boundIndexCache(state, protection, {
            maxCachedRows: 0,
            shedBytes: 0,
            evictedBytes: () => 1,
          }).state,
        protection,
      );

      // 10 rows are new; walking a tenth of the 190 held again would show here.
      expect(walkedBytes).toBeLessThan(rowBytes * 20);
    });

    it("walks no row again once a read cuts a range into fragments", () => {
      const protection: IndexCacheProtection = new Map([
        [KEY, { spans: [], anchors: [10, 150] }],
      ]);

      const { walkedBytes, rowBytes } = measureAfter(
        (state) => readRange(state, 50, 10, "r2"),
        protection,
      );

      // 10 rows are new; walking a tenth of the 190 held again would show here.
      expect(walkedBytes).toBeLessThan(rowBytes * 20);
    });
  });
});
