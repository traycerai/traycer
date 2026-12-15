import { describe, expect, it } from "vitest";
import { interviewAnchorText } from "@/components/courier/use-thread-anchor-text";

describe("interview thread anchor text", () => {
  it("returns non-empty questions one per line", () => {
    expect(
      interviewAnchorText([
        { question: "  First\nquestion " },
        { question: "Second" },
        { question: "  " },
      ]),
    ).toBe("First question\nSecond");
  });
});
