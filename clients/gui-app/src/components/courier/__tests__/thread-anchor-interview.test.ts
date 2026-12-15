import { describe, expect, it } from "vitest";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  anchorTextIn,
  interviewAnchorText,
} from "@/components/courier/use-thread-anchor-text";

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
  it("uses an interview block's questions as anchor text", () => {
    const messages = [
      {
        role: "assistant",
        messageId: "message-1",
        blocks: [
          {
            blockId: "block-1",
            type: "interview",
            questions: [{ question: "First?" }, { question: "Second?" }],
          },
        ],
      },
    ] as OpenMessage[];
    expect(anchorTextIn(messages, "block-1")).toBe("First?\nSecond?");
  });
});
