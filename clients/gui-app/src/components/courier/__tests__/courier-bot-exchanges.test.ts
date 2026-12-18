import { describe, expect, it } from "vitest";
import {
  exchangeLineFailure,
  exchangeLineWords,
  joinedExchange,
  type CourierExchange,
} from "@/components/courier/courier-bot-exchanges";

function exchange(
  direction: CourierExchange["direction"],
  peers: ReadonlyArray<string>,
  messages: number,
  messageId: string | null,
): CourierExchange {
  return { direction, peers, messages, failed: 0, failedPeers: [], messageId };
}

describe("Courier bot exchange lines", () => {
  it.each([
    [exchange("sent", ["a"], 1, "first"), { before: "Messaged", after: null }],
    [
      exchange("sent", ["a"], 2, "first"),
      { before: "Messaged", after: "twice" },
    ],
    [
      exchange("sent", ["a"], 3, "first"),
      { before: "Messaged", after: "3 times" },
    ],
    [
      exchange("received", ["a"], 1, "first"),
      { before: "Heard from", after: null },
    ],
    [
      exchange("received", ["a"], 2, "first"),
      { before: "Heard from", after: "twice" },
    ],
    [
      exchange("received", ["a"], 4, "first"),
      { before: "Heard from", after: "4 times" },
    ],
    [
      exchange("both", ["a"], 1, "first"),
      { before: "Exchanged messages with", after: null },
    ],
    [
      exchange("both", ["a"], 2, "first"),
      { before: "Exchanged 2 messages with", after: null },
    ],
    [
      exchange("both", ["a"], 4, "first"),
      { before: "Exchanged 4 messages with", after: null },
    ],
    [
      exchange("sent", ["a", "b"], 4, "first"),
      { before: "Messaged", after: null },
    ],
    [
      exchange("received", ["a", "b"], 4, "first"),
      { before: "Heard from", after: null },
    ],
    [
      exchange("both", ["a", "b"], 4, "first"),
      { before: "Exchanged messages with", after: null },
    ],
  ] as const)("speaks %o as %o", (line, words) => {
    expect(exchangeLineWords(line)).toEqual(words);
  });

  it("joins same-direction lines across peers without losing the first message", () => {
    expect(
      joinedExchange(
        exchange("sent", ["a"], 2, "first"),
        exchange("sent", ["b"], 3, "later"),
      ),
    ).toEqual(exchange("sent", ["a", "b"], 5, "first"));
    expect(
      joinedExchange(
        exchange("received", ["a"], 1, "first"),
        exchange("received", ["b"], 1, "first"),
      ),
    ).toEqual(exchange("received", ["a", "b"], 2, "first"));
  });

  it.each([
    [exchange("sent", ["a"], 1, "first"), 1, ["a"], "not delivered"],
    [exchange("sent", ["a"], 3, "first"), 1, ["a"], "1 not delivered"],
    [
      exchange("sent", ["a", "b", "c"], 4, "first"),
      2,
      ["a", "c"],
      "2 not delivered",
    ],
    [exchange("sent", ["a"], 1, "first"), 0, [], null],
  ] as const)(
    "describes failed deliveries for %o",
    (line, failed, failedPeers, expected) => {
      expect(exchangeLineFailure({ ...line, failed, failedPeers })).toBe(
        expected,
      );
    },
  );

  it("joins opposite directions only for equal peer sets, regardless of order", () => {
    expect(
      joinedExchange(
        exchange("sent", ["a"], 1, "first"),
        exchange("received", ["b"], 1, "first"),
      ),
    ).toBeNull();
    expect(
      joinedExchange(
        exchange("sent", ["a", "b"], 2, "first"),
        exchange("received", ["b", "a"], 3, "later"),
      ),
    ).toEqual(exchange("both", ["a", "b"], 5, "first"));
    expect(
      joinedExchange(
        exchange("both", ["a"], 2, "first"),
        exchange("both", ["a"], 3, "first"),
      ),
    ).toEqual(exchange("both", ["a"], 5, "first"));
  });

  it("opens at the first message with a receipt when the run's first send has none", () => {
    expect(
      joinedExchange(
        exchange("sent", ["a"], 1, null),
        exchange("received", ["a"], 1, "reply"),
      )?.messageId,
    ).toBe("reply");
    // A message in another chat's conversation is no place to open the
    // first chat's at.
    expect(
      joinedExchange(
        exchange("sent", ["a"], 1, null),
        exchange("sent", ["b"], 1, "other"),
      )?.messageId,
    ).toBeNull();
  });
});
