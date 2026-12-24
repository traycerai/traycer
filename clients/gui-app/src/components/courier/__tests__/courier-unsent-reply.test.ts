import { describe, expect, it } from "vitest";
import { unsentReplyPlace } from "@/components/courier/courier-unsent-reply";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";

describe("unsentReplyPlace", () => {
  const asked: ChatMessage = makeMessage(0, "user");
  const answered: ChatMessage = {
    ...makeMessage(1, "assistant"),
    segments: [
      { id: "plan", kind: "text", markdown: "Done.", isStreaming: false },
    ],
    completedAt: 2,
  };

  it("places it at the last text of a finished answer the conversation does not draw", () => {
    const longer: ChatMessage = {
      ...answered,
      segments: [
        { id: "first", kind: "text", markdown: "Looking.", isStreaming: false },
        ...answered.segments,
        { id: "blank", kind: "text", markdown: "  ", isStreaming: false },
      ],
    };

    expect(unsentReplyPlace([asked, longer], [asked])).toEqual({
      messageId: longer.id,
      blockId: "plan",
    });
  });

  it("stays quiet while the bot works, once it sent something, and with no answer", () => {
    expect(
      unsentReplyPlace([asked, { ...answered, completedAt: null }], [asked]),
    ).toBeNull();
    expect(unsentReplyPlace([asked, answered], [asked, answered])).toBeNull();
    expect(
      unsentReplyPlace([asked, { ...answered, segments: [] }], [asked]),
    ).toBeNull();
  });
});
