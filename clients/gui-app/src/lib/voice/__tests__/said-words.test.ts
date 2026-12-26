import { describe, expect, it } from "vitest";
import { wereSaid } from "@/lib/voice/said-words";

describe("wereSaid", () => {
  // The answer route's own cases: the two sides must never disagree about a
  // text.
  it.each([
    ["call it Monday", "Monday", true],
    ["MONDAY afternoon, please", "Monday afternoon.", true],
    ["Is it Monday?", "Monday", true],
    ["Monday\u2019s fine", "Monday", true],
    [
      "\u6708\u66dc\u65e5\u306b\u3057\u3066\u304f\u3060\u3055\u3044",
      "\u6708\u66dc\u65e5",
      true,
    ],
    ["Monday", "Friday, instead", false],
    ["Monday", "Monday afternoon", false],
    ["Monday or Friday", "Friday or Monday", false],
    ["Mondays are fine", "Monday", false],
    ["I can't do Monday", "I can", false],
    ["Monday", "...", false],
    // A word between them, however small, breaks the run.
    ["Monday, uh, afternoon", "Monday afternoon", false],
  ])("finds in %j the text %j: %s", (said, text, found) => {
    expect(wereSaid(said, text)).toBe(found);
  });
});
