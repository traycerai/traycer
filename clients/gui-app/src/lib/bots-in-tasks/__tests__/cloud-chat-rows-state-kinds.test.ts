import { describe, expect, it } from "vitest";
import { cloudChatRowsStateKinds } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";

/**
 * Whether rows fetched at a time state their kinds: the host's list states
 * them, and they were fetched strictly after the app knew it did.
 */
describe("cloudChatRowsStateKinds", () => {
  const SINCE = 5000;

  it("is false for a list that states no kinds, however late its rows were fetched", () => {
    expect(
      cloudChatRowsStateKinds({ states: false, since: SINCE }, SINCE + 1000),
    ).toBe(false);
  });

  it.each([
    ["before it", SINCE - 1, false],
    ["in the same millisecond", SINCE, false],
    ["a millisecond after it", SINCE + 1, true],
  ])("for rows fetched %s, is %s", (_when, fetchedAt, expected) => {
    expect(
      cloudChatRowsStateKinds({ states: true, since: SINCE }, fetchedAt),
    ).toBe(expected);
  });
});
