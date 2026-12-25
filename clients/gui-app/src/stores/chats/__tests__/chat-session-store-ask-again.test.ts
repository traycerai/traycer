import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHarness,
  streamAt,
  viewsOf,
  type Harness,
} from "./chat-transcript-views-harness";
import {
  askAt,
  chatOf,
  deliver,
  weighing,
} from "./focused-exchange-chat-fixtures";

const harnesses: Harness[] = [];

afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.handle.dispose();
  vi.useRealTimers();
});

/** A Focused chat open on eighty rows, those from `tailFrom` on loaded. */
function opened(tailFrom: number) {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  const chat = weighing(
    chatOf(80, () => false),
    () => 100_000,
  );
  const harness = createHarness("focused", true);
  harnesses.push(harness);
  const stream = streamAt(harness.session, 0);
  deliver(stream, "focused", chat, tailFrom);
  return { stream, state: () => harness.handle.store.getState() };
}

describe("askAgainForMissingRows", () => {
  it("sends an unanswered request again at once", () => {
    const { stream, state } = opened(80);
    const asked = stream.ranges.length;
    const { fromOrdinal, toOrdinal } = askAt(stream, -1);
    expect(toOrdinal).toBe(79);
    vi.advanceTimersByTime(2_000);
    expect(stream.ranges).toHaveLength(asked);

    state().askAgainForMissingRows();

    expect(stream.ranges).toHaveLength(asked + 1);
    expect(askAt(stream, -1)).toMatchObject({ fromOrdinal, toOrdinal });
  });

  it("sends nothing when nothing is missing", () => {
    const { stream, state } = opened(0);

    state().askAgainForMissingRows();

    expect(stream.ranges).toEqual([]);
  });

  it("leaves a waiting page of older rows waiting, so no second one goes out", () => {
    const { stream, state } = opened(70);
    expect(state().readOlderFocusedRows(4 * 1024 * 1024, false)).toBe("asked");

    state().askAgainForMissingRows();

    expect(state().readOlderFocusedRows(4 * 1024 * 1024, true)).toBe("waiting");
    expect(stream.ranges).toHaveLength(1);
  });
});

it("asks the session again for Focused where the session serves that view too", () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  const harness = createHarness("detailed", false);
  harnesses.push(harness);
  const stream = streamAt(harness.session, 0);
  deliver(
    stream,
    "detailed",
    chatOf(80, () => false),
    80,
  );
  const asked = stream.ranges.length;
  expect(asked).toBeGreaterThan(0);

  viewsOf(harness).openAgain("focused");

  expect(stream.ranges).toHaveLength(asked + 1);
});
