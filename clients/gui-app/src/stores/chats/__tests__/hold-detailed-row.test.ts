import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { holdDetailedRow } from "@/stores/chats/hold-detailed-row";
import {
  answer,
  createHarness,
  inIndex,
  oneRow,
  streamAt,
  viewsOf,
  type FakeStream,
  type Harness,
} from "./chat-transcript-views-harness";
import {
  answerAsk,
  answerLastAsk,
  chatOf,
  deliver,
  snapshotOf,
} from "./focused-exchange-chat-fixtures";
import {
  hostSkeleton,
  hostSnapshot,
  runningTurnTranscript,
  type HostTranscript,
} from "./held-records-host-fixture";

/**
 * The screen a jump opens on kept loaded in the Detailed view, wherever its
 * index lists the jump's row.
 */

// Sixty rows with the newest twenty loaded: only a hold asks for an early one.
const ROWS = 60;
const TAIL_FROM = 40;
const chat = chatOf(ROWS, () => false);
const ROW_ID = chat.entries[2].rowId;

/** `chat` with the held row listed at 5, and the row from there at 2. */
function swap<T>(rows: readonly T[]): T[] {
  return rows.map((row, at) => {
    if (at === 2) return rows[5];
    return at === 5 ? rows[2] : row;
  });
}
const moved: HostTranscript = {
  ...chat,
  entries: swap(chat.entries),
  rows: swap(chat.rows),
};

/** `chat` whose index no longer lists the held row. */
const without: HostTranscript = {
  ...chat,
  entries: chat.entries.map((entry, at) =>
    at === 2 ? { ...entry, rowId: "another-row" } : entry,
  ),
};

/** The snapshot and complete index of `listed` at `epoch`. */
function renumber(
  stream: FakeStream,
  listed: HostTranscript,
  epoch: number,
): void {
  const frame = snapshotOf(listed, TAIL_FROM);
  answer(stream, {
    ...frame,
    snapshot: { ...frame.snapshot, transcriptEpoch: epoch },
  });
  stream.callbacks.onSkeletonChunk(
    hostSkeleton(listed, epoch, { fromOrdinal: 0, toOrdinal: ROWS }),
  );
}

/** The screen that opens on the row at `ordinal`, one row of it above. */
const screenOn = (ordinal: number): readonly number[] =>
  Array.from({ length: 10 }, (_unused, at) => ordinal - 1 + at);

/** Lets the hold follow the write it saw. */
const followed = (): Promise<void> => Promise.resolve();

const harnesses: Harness[] = [];

function heldRow() {
  const harness = createHarness("detailed", true);
  harnesses.push(harness);
  const stream = streamAt(harness.session, 0);
  deliver(stream, "detailed", chat, TAIL_FROM);
  const views = viewsOf(harness);
  const release = holdDetailedRow(views, ROW_ID);
  const store = () => views.storeOf("detailed");
  const held = () => store().getState().heldReadOrdinals;
  expect(held()).toEqual(screenOn(2));
  return { harness, stream, release, store, held };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
});

afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.handle.dispose();
  vi.useRealTimers();
});

describe("holdDetailedRow", () => {
  it("moves the hold to the row's ordinal in a new epoch", async () => {
    const { stream, release, held, store } = heldRow();
    const asked = stream.ranges.length;

    renumber(stream, moved, 2);
    await followed();

    expect(held()).toEqual(screenOn(5));
    // The new index can request the old screen before the hold moves.
    // Let overlapping reads finish and check the whole landing screen.
    const screen = screenOn(5);
    for (let i = asked; i < asked + screen.length; i++) {
      const request = stream.ranges.at(i);
      if (!request) break;
      expect(request.epoch).toBe(2);
      answerAsk(stream, moved, request);
      await followed();
    }
    const { spans } = store().getState().transcriptWindow;
    for (const at of screen) {
      const loaded = spans.some(
        (span) =>
          span.rowIds[at - span.fromOrdinal] === moved.entries[at].rowId,
      );
      expect(loaded).toBe(true);
    }
    release();
    expect(held()).toEqual([]);
  });

  it("holds nothing while the index does not list the row", async () => {
    const { stream, held } = heldRow();

    renumber(stream, without, 2);
    await followed();
    expect(held()).toEqual([]);

    renumber(stream, moved, 3);
    await followed();
    expect(held()).toEqual(screenOn(5));
  });

  it("keeps the hold through a rebuild of the same epoch", async () => {
    const { stream, store, held } = heldRow();
    const seen: ReadonlyArray<number>[] = [];
    onTestFinished(
      store().subscribe((state) => {
        seen.push(state.heldReadOrdinals);
      }),
    );

    renumber(stream, chat, 1);
    await followed();

    expect(seen.length).toBeGreaterThan(0);
    for (const ordinals of seen) expect(ordinals).toEqual(screenOn(2));
    expect(held()).toEqual(screenOn(2));
  });

  it("holds nothing after a release that beats the move", async () => {
    const { stream, release, held } = heldRow();

    renumber(stream, moved, 2);
    release();
    expect(held()).toEqual([]);

    await followed();
    expect(held()).toEqual([]);
  });

  it("leaves another surface's hold of the old ordinal", async () => {
    const { stream, release, store, held } = heldRow();
    store().getState().holdTranscriptOrdinal(2);

    renumber(stream, moved, 2);
    await followed();
    expect(held()).toEqual([2, ...screenOn(5)]);
    release();

    expect(held()).toEqual([2]);
  });

  it("follows the Detailed view to the window beside the session", async () => {
    const { harness, stream, release, held } = heldRow();
    const sessionHeld = () => harness.handle.store.getState().heldReadOrdinals;
    const frame = snapshotOf(chat, TAIL_FROM);

    answer(
      stream,
      inIndex("focused", {
        ...frame,
        snapshot: { ...frame.snapshot, transcriptEpoch: 2 },
      }),
    );
    deliver(streamAt(harness.beside, 0), "detailed", chat, TAIL_FROM);
    await followed();

    expect(held()).toEqual(screenOn(2));
    expect(sessionHeld()).toEqual([]);
    release();
    expect(held()).toEqual([]);
    expect(sessionHeld()).toEqual([]);
  });

  it("leaves out the rows it draws from a running turn below the row", () => {
    const harness = createHarness("focused", true);
    harnesses.push(harness);
    const running = runningTurnTranscript([]);
    answer(streamAt(harness.session, 0), inIndex("focused", oneRow("mine", 1)));
    const views = viewsOf(harness);
    views.open("detailed");
    const stream = streamAt(harness.beside, 0);
    answer(stream, hostSnapshot(running, 1));
    const { getState } = views.storeOf("detailed");
    const newest = [48, 49, 50, 51, 52, 53];
    getState().holdTranscriptOrdinals(newest);
    stream.callbacks.onSkeletonChunk(
      hostSkeleton(running, 1, {
        fromOrdinal: 0,
        toOrdinal: running.rows.length,
      }),
    );
    answerLastAsk(stream, running);

    const release = holdDetailedRow(views, running.entries[39].rowId);

    // 40 is the person's message the turn answers.
    expect(getState().heldReadOrdinals).toEqual([...newest, 38, 39, 40]);
    release();
  });
});
