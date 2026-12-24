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

  it("keeps the reply through later turns the conversation leaves out", () => {
    const running: ChatMessage = {
      ...makeMessage(2, "assistant"),
      segments: [],
      completedAt: null,
    };
    const place = { messageId: answered.id, blockId: "plan" };

    expect(unsentReplyPlace([asked, answered, running], [asked])).toEqual(
      place,
    );
    expect(
      unsentReplyPlace(
        [asked, answered, { ...running, completedAt: 3 }],
        [asked],
      ),
    ).toEqual(place);
  });

  it("does not answer the person's newer message with an older reply", () => {
    const again: ChatMessage = makeMessage(2, "user");
    expect(
      unsentReplyPlace([asked, answered, again], [asked, again]),
    ).toBeNull();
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
