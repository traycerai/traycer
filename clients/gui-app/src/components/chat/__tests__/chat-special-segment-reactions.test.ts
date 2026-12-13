import { describe, expect, it } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  rowPaintsNothing,
  withholdUnpaintedRows,
} from "@/components/chat/chat-special-segment";
import type { ChatMessage } from "@/stores/composer/chat-store";

const REACTION = {
  onMessageId: "record-1",
  onBlockId: "block-1",
  emoji: "👍",
} as const;

function reactionRow(index: number): ChatMessage {
  return {
    ...makeMessage(index, "user"),
    structuredContent: personReactionContent(REACTION),
  };
}

function typedRow(index: number): ChatMessage {
  return {
    ...makeMessage(index, "user"),
    structuredContent: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hello" }] },
      ],
    },
  };
}

describe("rowPaintsNothing", () => {
  it("is true for a person's reaction row, whatever its status", () => {
    expect(rowPaintsNothing(reactionRow(1))).toBe(true);
    expect(
      rowPaintsNothing({ ...reactionRow(2), statusLabel: "Sending" }),
    ).toBe(true);
  });

  it("is true for a cleared reaction", () => {
    expect(
      rowPaintsNothing({
        ...makeMessage(1, "user"),
        structuredContent: personReactionContent({ ...REACTION, emoji: null }),
      }),
    ).toBe(true);
  });

  it("is false for a reaction-shaped row an agent sent: it is drawn as its row", () => {
    expect(
      rowPaintsNothing({
        ...reactionRow(1),
        agentSenderInfo: {
          agentId: "agent-1",
          senderTitle: "Another agent",
          expectReply: false,
          responseId: null,
        },
      }),
    ).toBe(false);
  });

  it("is false for a typed user row, a user row with no content and an assistant row", () => {
    expect(rowPaintsNothing(typedRow(1))).toBe(false);
    expect(rowPaintsNothing(makeMessage(2, "user"))).toBe(false);
    expect(rowPaintsNothing(makeMessage(3, "assistant"))).toBe(false);
  });
});

describe("withholdUnpaintedRows", () => {
  it("drops a person's reaction row and keeps the rows around it, in order", () => {
    const before = typedRow(1);
    const reaction = reactionRow(2);
    const after = makeMessage(3, "assistant");

    expect(withholdUnpaintedRows([before, reaction, after])).toEqual([
      before,
      after,
    ]);
  });

  it("returns the same array when no row is a reaction", () => {
    const rows = [typedRow(1), makeMessage(2, "assistant")];

    expect(withholdUnpaintedRows(rows)).toBe(rows);
  });
});
