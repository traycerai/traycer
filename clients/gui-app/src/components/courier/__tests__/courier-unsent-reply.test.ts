import { describe, expect, it } from "vitest";
import { endsOnUnsentReply } from "@/components/courier/courier-unsent-reply";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";

describe("endsOnUnsentReply", () => {
  const asked: ChatMessage = makeMessage(0, "user");
  const answered: ChatMessage = {
    ...makeMessage(1, "assistant"),
    segments: [
      { id: "plan", kind: "text", markdown: "Done.", isStreaming: false },
    ],
    completedAt: 2,
  };

  it("says so for a finished answer the conversation does not draw", () => {
    expect(endsOnUnsentReply([asked, answered], [asked])).toBe(true);
  });

  it("stays quiet while the bot works, once it sent something, and with no answer", () => {
    expect(
      endsOnUnsentReply([asked, { ...answered, completedAt: null }], [asked]),
    ).toBe(false);
    expect(endsOnUnsentReply([asked, answered], [asked, answered])).toBe(false);
    expect(
      endsOnUnsentReply([asked, { ...answered, segments: [] }], [asked]),
    ).toBe(false);
  });
});
