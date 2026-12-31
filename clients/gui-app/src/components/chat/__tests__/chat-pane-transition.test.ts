import { describe, expect, it } from "vitest";
import { needsFreshChatList } from "../chat-pane-transition";

// Only a change of actual list reaches this boundary. Kind, history, and
// the presence of a notice decide *when* that happens in the real tile.
// Neither the outgoing saved place nor the visible paragraph decides it.
describe("when the other chat view reaches the screen", () => {
  const cases = [
    ["an untouched tail", false, false, false, false],
    ["an untouched tail and a saved destination", false, false, true, true],
    ["an active reader", true, false, false, false],
    ["an active reader and a saved destination", true, false, true, false],
    ["a pending jump", false, true, false, true],
    ["a pending jump over a saved place", false, true, true, true],
    ["a pending jump after a scroll", true, true, false, true],
    [
      "a pending jump after a scroll over a saved place",
      true,
      true,
      true,
      true,
    ],
  ] as const;
  it.each(cases)("%s", (_title, ...settings) => {
    const [readerMoved, jumpPending, destinationHasPosition, expected] =
      settings;
    const state = { readerMoved, jumpPending, destinationHasPosition };
    expect(needsFreshChatList({ ...state, preferenceChanged: false })).toBe(
      expected,
    );
    expect(needsFreshChatList({ ...state, preferenceChanged: true })).toBe(
      true,
    );
  });
});
