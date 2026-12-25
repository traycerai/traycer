import { afterEach, expect, it } from "vitest";
import {
  createHarness,
  streamAt,
  viewsOf,
  type FakeStream,
  type Harness,
} from "./chat-transcript-views-harness";
import { askAt, chatOf, deliver } from "./focused-exchange-chat-fixtures";
import { hostAnswer } from "./held-records-host-fixture";

const harnesses: Harness[] = [];

afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.handle.dispose();
});

const CHAT = chatOf(80, () => false);

/** The Detailed window beside a Focused session, no row of it loaded. */
function detailedBeside() {
  const harness = createHarness("focused", true);
  harnesses.push(harness);
  deliver(streamAt(harness.session, 0), "focused", CHAT, 0);
  const views = viewsOf(harness);
  views.open("detailed");
  const stream = streamAt(harness.beside, 0);
  deliver(stream, "detailed", CHAT, 80);
  return { stream, state: () => views.storeOf("detailed").getState() };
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
  { reader: "a jump", ask: "requestTranscriptOrdinal" },
  { reader: "find", ask: "requestFindReadOrdinal" },
  { reader: "a card", ask: "holdTranscriptOrdinal" },
] as const)(
  "reads the row $reader needs while no row of the first screen is complete",
  ({ ask }) => {
    const { stream, state } = detailedBeside();
    state()[ask](5);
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
