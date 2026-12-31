import { setBlockingRead } from "./jump-hydration-fixture";
import { afterEach, expect, it } from "vitest";
import {
  answer,
  createHarness,
  streamAt,
  viewsOf,
  type FakeStream,
  type Harness,
} from "./chat-transcript-views-harness";
import {
  answerLastAsk,
  askAt,
  chatOf,
  deliver,
} from "./focused-exchange-chat-fixtures";
import {
  hostAnswer,
  hostSkeleton,
  hostSnapshot,
  runningTurnTranscript,
} from "./held-records-host-fixture";

const harnesses: Harness[] = [];

afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.handle.dispose();
});

const CHAT = chatOf(80, () => false);

/** The Detailed window beside a Focused session, not answered yet. */
function openedBeside() {
  const harness = createHarness("focused", true);
  harnesses.push(harness);
  deliver(streamAt(harness.session, 0), "focused", CHAT, 0);
  const views = viewsOf(harness);
  views.open("detailed");
  return {
    stream: streamAt(harness.beside, 0),
    state: () => views.storeOf("detailed").getState(),
  };
}

/** That window with its index, and no row of it loaded. */
function detailedBeside() {
  const opened = openedBeside();
  deliver(opened.stream, "detailed", CHAT, 80);
  return opened;
}

/** The host has every row asked for incomplete, as in a turn being written. */
function answerIncomplete(stream: FakeStream): void {
  const request = askAt(stream, -1);
  const frame = hostAnswer(CHAT, request, request.epoch);
  stream.callbacks.onRange({
    ...frame,
    range: { ...frame.range, incompleteRowIds: [...frame.range.rowIds] },
  });
}

it.each([
  { reader: "a jump", ask: "jump" },
  { reader: "find", ask: "requestFindReadOrdinal" },
  { reader: "a card", ask: "holdTranscriptOrdinal" },
] as const)(
  "reads the row $reader needs while no row of the first screen is complete",
  ({ ask }) => {
    const { stream, state } = detailedBeside();
    if (ask === "holdTranscriptOrdinal") state().holdTranscriptOrdinal(5);
    else setBlockingRead(state(), ask, 5);
    expect(askAt(stream, -1).toOrdinal).toBe(79);

    answerIncomplete(stream);

    expect(askAt(stream, -1)).toMatchObject({ fromOrdinal: 5, toOrdinal: 5 });
  },
);

it("reads nothing more while no row of the first screen is complete and none is needed", () => {
  const { stream } = detailedBeside();
  const asked = stream.ranges.length;

  answerIncomplete(stream);

  expect(stream.ranges).toHaveLength(asked);
});

it("leaves the reads unsettled until the first screen is in, though a turn runs", () => {
  const host = runningTurnTranscript([]);
  const { stream, state } = openedBeside();
  answer(stream, hostSnapshot(host, 1));
  stream.callbacks.onSkeletonChunk(
    hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
  );
  expect(askAt(stream, -1).toOrdinal).toBe(host.rows.length - 1);
  expect(state().transcriptReadsSettled).toBe(false);

  answerLastAsk(stream, host);
  expect(state().transcriptReadsSettled).toBe(true);
});
