/**
 * The index memory sizer: a measure walks only what it has not sized before,
 * because the store replaces what it holds and never changes it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  indexStreamClientFactory,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "../artifact-index-session";
import { createIndexMemorySizer } from "../artifact-index-memory";
import {
  indexPinOf,
  withoutAnswerContent,
  type ArtifactIndexState,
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
});
